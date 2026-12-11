# Tab: a Latte subscription you can close at any time

Latte sells hosted test runs. A paid plan (Double, House Blend) is paid as a
**tab**: the subscriber locks the plan price in ada, and it streams to Latte
second by second over the plan period. The subscriber can close the tab at any
moment and get back the part that has not streamed yet.

The tab is built on the contracts-library **linear vesting** contract
(`contracts_library/vesting`). It keeps the library's datum, its streaming
maths and its claim rules, and adds one thing the library does not have: an
early close with a refund. (In the library, the locker can only recover funds
after `recovery_time`, which is after the schedule has fully vested.)

## Actors

| Actor | Role in the vesting datum | Can do |
|---|---|---|
| **Latte** (operator) | `beneficiary` | `Draw` what has streamed so far |
| **Subscriber** | `locker` | `Close` the tab at any time |

Both are a `Credential`, checked with the library's
`authorization.is_authorized` (a key signs; a script runs as a withdraw-0).

## Assets

Ada only. A tab's bundle has exactly one entry: lovelace, with `total` = the
plan price. A tab with any other bundle cannot be drawn or closed, so the lock
builder must refuse to create one.

## Validator `tab`

**Parameters** (fixed per deployment, so every Latte tab shares one address):

| Parameter | Type | Meaning |
|---|---|---|
| `operator` | `Credential` | Latte's credential. A tab is only drawable if its `beneficiary` equals this. |
| `payout` | `Address` | Where Latte's share goes when a subscriber closes a tab. |

**Datum**: the library's `VestingDatum`, unchanged:
`beneficiary` (must be `operator`), `locker` (the subscriber), `vesting`
(one lovelace entry), `start_time`, `end_time`, `recovery_time`. Times are
POSIX milliseconds. `recovery_time` is unused by `tab` but kept so the datum
stays a valid library datum.

**Redeemer**: `Draw` (`Constr 0`) or `Close` (`Constr 1`). These have the same
encoding as the library's `Claim` and `Cancel`.

### `Draw` (Latte takes what has streamed)

Holds when:

1. The datum's `beneficiary` equals the `operator` parameter.
2. The library's `linear.validate_claim` accepts the spend. In short: the
   operator is authorised; `now` is the finite **lower** bound of the validity
   range; and at least `total - vested(now)` stays in a continuing output.
   That output must have the same full address, the same inline datum, and no
   extra tokens. The library's rules against double satisfaction and merging
   apply unchanged.

Using the lower bound is safe here: the real time is at or after it, so Latte
can only ever draw less than it has earned, never more.

### `Close` (the subscriber ends the tab)

Holds when:

1. The `locker` (subscriber) is authorised.
2. `start_time < end_time`.
3. The validity range has a finite **upper** bound, used as `now`.
4. Let `held` = lovelace in the tab UTxO and
   `still_locked = total - vested(total, start, end, now)`.
   Latte is owed `owed = held - still_locked`. If `owed > 0`, an output must
   pay at least `owed` lovelace to `payout`, and carry the **inline datum**
   equal to this tab's own output reference.

The subscriber keeps everything else and chooses where it goes.

**Why the upper bound.** The ledger only promises that the real time is inside
the validity range. If `Close` used the lower bound, a subscriber could set it
to `start_time` and pay Latte nothing. With the upper bound, the real time is
at or before `now`, so `vested(now)` is at least what Latte truly earned. A
subscriber who sets a late upper bound only pays Latte more.

**Why the datum tag.** Without it, one payout output could be counted for two
tabs closed in the same transaction (double satisfaction). Tagging each payout
with its own tab's output reference makes every payout belong to exactly one
tab.

## Transactions (off-chain)

- **Open a tab** (lock): pay `total` lovelace (at least min-UTxO) to the `tab`
  address with an inline `VestingDatum` where `beneficiary = operator`. No
  script runs, so the builder must get the datum right.
- **Draw**: as the library's claim, with the `Draw` redeemer.
- **Close**: spend the tab with `Close`. Set a finite upper bound near the
  current time. Pay `owed` to `payout` with the inline datum tag, and the rest
  to the subscriber. If `0 < owed < min-UTxO`, the payout output must still
  meet min-UTxO; the subscriber covers the difference from their refund.

## What Latte checks before giving credit (off-chain)

The chain does not check a lock, so anyone can create a UTxO at the tab
address. Latte grants plan credit only for a tab whose datum has:
`beneficiary = operator`; a single lovelace entry whose `total` equals the plan
price; `end_time - start_time` equal to the plan period; `start_time` close to
when it was opened; and a UTxO value of at least `total`.

## Invariants

- **T1**: Latte can never draw more than `vested(now)` of a tab (from the library).
- **T2**: A subscriber can close at any time and never pays Latte less than
  `vested(real time) - already drawn`.
- **T3**: A subscriber never pays Latte more than `held - still_locked`, so an
  early close refunds the unstreamed part.
- **T4**: One payout output pays for one tab only.
- **T5**: Only the subscriber can close; only the operator can draw.

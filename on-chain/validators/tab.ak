use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{
  Address, Credential, Script, VerificationKey, from_script,
  from_verification_key,
}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/authorization
use contracts_library/vesting/linear.{validate_claim, vested_quantity}
use contracts_library/vesting/types.{VestedAsset, VestingDatum}

// Latte's subscription tab. See spec/tab.md.
//
// A tab is a contracts-library linear vesting UTxO: the subscriber (locker)
// locks the plan price in ada and it streams to Latte (beneficiary) over the
// plan period. Latte draws with the library's own claim rules. On top of the
// library, the subscriber can close the tab at any time: Latte gets what has
// streamed, the subscriber gets the rest back.

/// Actions on a tab. Same encoding as the library's `Claim` / `Cancel`.
pub type TabAction {
  /// Latte takes what has streamed so far.
  Draw
  /// The subscriber ends the tab early and takes back the unstreamed part.
  Close
}

validator tab(operator: Credential, payout: Address) {
  spend(
    datum: Option<VestingDatum>,
    action: TabAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    let total = ada_total(d)
    when action is {
      Draw -> {
        // Only tabs opened for this operator can be drawn.
        expect d.beneficiary == operator
        validate_claim(d, own_input.output, tx)
      }
      Close -> {
        let  
            Transaction {
              outputs,
              validity_range,
              extra_signatories,
              withdrawals,
              ..
            }
          = tx
        expect
          authorization.is_authorized(d.locker, extra_signatories, withdrawals)
        expect d.start_time < d.end_time
        // `now` is the UPPER bound: the real time is at or before it, so
        // vested(now) never under-pays the operator. (spec/tab.md, Close)
        expect Finite(now) = validity_range.upper_bound.bound_type
        let owed = owed_on_close(d, total, own_input.output, now)
        owed <= 0 || list.any(
          outputs,
          fn(output) { pays_operator(output, payout, own_ref, owed) },
        )
      }
    }
  }

  else(_) {
    fail
  }
}

/// A tab holds ada only: exactly one bundle entry, for lovelace, with a
/// non-negative total. Anything else fails.
fn ada_total(d: VestingDatum) -> Int {
  expect [asset] = d.vesting
  expect asset.policy == assets.ada_policy_id
  expect asset.name == assets.ada_asset_name
  expect asset.total >= 0
  asset.total
}

/// Lovelace the operator is owed when the tab closes at `now`: everything in
/// the UTxO beyond what has not streamed yet.
pub fn owed_on_close(
  d: VestingDatum,
  total: Int,
  tab_utxo: Output,
  now: Int,
) -> Int {
  let still_locked = total - vested_quantity(
    total,
    d.start_time,
    d.end_time,
    now,
  )
  assets.lovelace_of(tab_utxo.value) - still_locked
}

/// The operator's payout for one tab: at `payout`, at least `owed` lovelace,
/// tagged with that tab's own output reference (no double satisfaction).
fn pays_operator(
  output: Output,
  payout: Address,
  own_ref: OutputReference,
  owed: Int,
) -> Bool {
  let tag: Data = own_ref
  output.address == payout && output.datum == InlineDatum(tag) && assets.lovelace_of(
    output.value,
  ) >= owed
}

// --------------------------------- TESTS --------------------------------------
// Schedule used throughout: 100 lovelace streaming over [1000, 2000].

const own_script = #"7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a"

const operator_key = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const subscriber_key =
  #"5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b"

const stranger_key = #"9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c"

const subscriber_script =
  #"5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c"

const token_policy = #"3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e"

const tx_id =
  #"1111111111111111111111111111111111111111111111111111111111111111"

fn operator() -> Credential {
  VerificationKey(operator_key)
}

fn payout() -> Address {
  from_verification_key(operator_key)
}

fn tab_datum() -> VestingDatum {
  VestingDatum {
    beneficiary: operator(),
    locker: VerificationKey(subscriber_key),
    vesting: [VestedAsset { policy: "", name: "", total: 100 }],
    start_time: 1000,
    end_time: 2000,
    recovery_time: 3000,
  }
}

fn ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: index }
}

fn tab_output(d: VestingDatum, lovelace: Int) -> Output {
  Output {
    address: from_script(own_script),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn tab_input(d: VestingDatum, lovelace: Int, index: Int) -> Input {
  Input { output_reference: ref(index), output: tab_output(d, lovelace) }
}

/// Latte's share of a closed tab, tagged with that tab's output reference.
fn payout_output(for_ref: OutputReference, lovelace: Int) -> Output {
  let tag: Data = for_ref
  Output {
    address: payout(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

fn refund_output(lovelace: Int) -> Output {
  Output {
    address: from_verification_key(subscriber_key),
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

fn tx_with(
  inputs: List<Input>,
  outputs: List<Output>,
  range: interval.Interval,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    validity_range: range,
    extra_signatories: signers,
  }
}

fn run(d: VestingDatum, action: TabAction, index: Int, tx: Transaction) -> Bool {
  tab.spend(operator(), payout(), Some(d), action, ref(index), tx)
}

// ------------------------------------------------------------------- Draw

test draw_streamed_half() {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [tab_output(tab_datum(), 50)],
    interval.after(1500),
    [operator_key],
  )
  run(tab_datum(), Draw, 0, tx)
}

test draw_everything_after_end() {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [],
    interval.after(2000),
    [operator_key],
  )
  run(tab_datum(), Draw, 0, tx)
}

test draw_more_than_streamed_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [tab_output(tab_datum(), 49)],
    interval.after(1500),
    [operator_key],
  )
  run(tab_datum(), Draw, 0, tx)
}

test draw_without_operator_signature_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [tab_output(tab_datum(), 50)],
    interval.after(1500),
    [stranger_key],
  )
  run(tab_datum(), Draw, 0, tx)
}

// A tab whose beneficiary is someone else is not a Latte tab, even if that
// someone signs.
test draw_tab_for_another_beneficiary_fails() fail {
  let d = VestingDatum {
    ..tab_datum(),
    beneficiary: VerificationKey(stranger_key),
  }
  let tx = tx_with(
    [tab_input(d, 100, 0)],
    [tab_output(d, 50)],
    interval.after(1500),
    [stranger_key],
  )
  run(d, Draw, 0, tx)
}

// Draw reads `now` from the LOWER bound; a range with no lower bound gives no
// `now`, so the draw is refused.
test draw_without_lower_bound_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [tab_output(tab_datum(), 50)],
    interval.before(1500),
    [operator_key],
  )
  run(tab_datum(), Draw, 0, tx)
}

// ------------------------------------------------------------------ Close

test close_midway_pays_operator_its_share() {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [payout_output(ref(0), 50), refund_output(50)],
    interval.between(1400, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_before_start_refunds_everything() {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [refund_output(100)],
    interval.between(500, 900),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

// Latte already drew 50 at t=1500; closing at t=1750 owes 25 more.
test close_after_a_draw_owes_only_the_new_part() {
  let tx = tx_with(
    [tab_input(tab_datum(), 50, 0)],
    [payout_output(ref(0), 25), refund_output(25)],
    interval.between(1700, 1750),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_after_end_pays_operator_everything() {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [payout_output(ref(0), 100)],
    interval.between(2500, 2600),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_underpaying_operator_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [payout_output(ref(0), 49), refund_output(51)],
    interval.between(1400, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

// The key attack: backdate the range to pay nothing. Close reads the UPPER
// bound, so a range ending at 1500 still owes 50.
test close_backdated_lower_bound_still_owes() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [refund_output(100)],
    interval.between(0, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_without_upper_bound_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [refund_output(100)],
    interval.after(900),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_payout_without_tag_fails() fail {
  let untagged = Output {
    address: payout(),
    value: assets.from_lovelace(50),
    datum: NoDatum,
    reference_script: None,
  }
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [untagged, refund_output(50)],
    interval.between(1400, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_payout_to_wrong_address_fails() fail {
  let tag: Data = ref(0)
  let elsewhere = Output {
    address: from_verification_key(stranger_key),
    value: assets.from_lovelace(50),
    datum: InlineDatum(tag),
    reference_script: None,
  }
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [elsewhere, refund_output(50)],
    interval.between(1400, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

// Two tabs closed together, one payout tagged for tab 0 only: tab 0 passes,
// tab 1 must fail (one payout cannot pay for two tabs).
test close_two_tabs_with_one_payout_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0), tab_input(tab_datum(), 100, 1)],
    [payout_output(ref(0), 100), refund_output(100)],
    interval.between(1400, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx) && run(tab_datum(), Close, 1, tx)
}

test close_two_tabs_with_two_payouts() {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0), tab_input(tab_datum(), 100, 1)],
    [payout_output(ref(0), 50), payout_output(ref(1), 50), refund_output(100)],
    interval.between(1400, 1500),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx) && run(tab_datum(), Close, 1, tx)
}

test close_by_stranger_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [payout_output(ref(0), 50), refund_output(50)],
    interval.between(1400, 1500),
    [stranger_key],
  )
  run(tab_datum(), Close, 0, tx)
}

test close_by_operator_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [payout_output(ref(0), 50), refund_output(50)],
    interval.between(1400, 1500),
    [operator_key],
  )
  run(tab_datum(), Close, 0, tx)
}

// A subscriber that is a script (multisig, smart wallet) authorises by
// running as a withdraw-0, via the library's pluggable authorization.
test close_by_script_subscriber() {
  let d = VestingDatum { ..tab_datum(), locker: Script(subscriber_script) }
  let tx = Transaction {
    ..tx_with(
      [tab_input(d, 100, 0)],
      [payout_output(ref(0), 50), refund_output(50)],
      interval.between(1400, 1500),
      [],
    ),
    withdrawals: [Pair(Script(subscriber_script), 0)],
  }
  run(d, Close, 0, tx)
}

// ------------------------------------------------------------ Shape rules

test tab_with_a_token_bundle_fails() fail {
  let d = VestingDatum {
    ..tab_datum(),
    vesting: [VestedAsset { policy: token_policy, name: "LATTE", total: 100 }],
  }
  let tx = tx_with(
    [tab_input(d, 100, 0)],
    [refund_output(100)],
    interval.between(500, 900),
    [subscriber_key],
  )
  run(d, Close, 0, tx)
}

test tab_with_two_entries_fails() fail {
  let d = VestingDatum {
    ..tab_datum(),
    vesting: [
      VestedAsset { policy: "", name: "", total: 100 },
      VestedAsset { policy: token_policy, name: "LATTE", total: 1 },
    ],
  }
  let tx = tx_with(
    [tab_input(d, 100, 0)],
    [refund_output(100)],
    interval.between(500, 900),
    [subscriber_key],
  )
  run(d, Close, 0, tx)
}

test tab_without_datum_fails() fail {
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    [refund_output(100)],
    interval.between(500, 900),
    [subscriber_key],
  )
  tab.spend(operator(), payout(), None, Close, ref(0), tx)
}

// ------------------------------------------------------- Sweeps over time
// Each check runs at every 25 ms from 0 to 3000, plus the schedule's edges.

fn close_times() -> List<Int> {
  list.concat(
    list.map(list.range(0, 120), fn(i) { i * 25 }),
    [999, 1001, 1999, 2001],
  )
}

fn exact_share_close(now: Int) -> Bool {
  let owed = owed_on_close(tab_datum(), 100, tab_output(tab_datum(), 100), now)
  let outputs = if owed > 0 {
    [payout_output(ref(0), owed), refund_output(100 - owed)]
  } else {
    [refund_output(100)]
  }
  let tx = tx_with(
    [tab_input(tab_datum(), 100, 0)],
    outputs,
    interval.between(now - 100, now),
    [subscriber_key],
  )
  run(tab_datum(), Close, 0, tx)
}

// Paying exactly what is owed always lets the subscriber close, at any time.
test sweep_close_with_exact_share_passes() {
  list.all(close_times(), exact_share_close)
}

// The operator's share stays between nothing and the whole tab, and never
// goes down as time passes.
test sweep_share_is_bounded_and_monotonic() {
  let at = fn(t) {
    owed_on_close(tab_datum(), 100, tab_output(tab_datum(), 100), t)
  }
  list.all(
    close_times(),
    fn(now) { at(now) >= 0 && at(now) <= 100 && at(now + 1) >= at(now) },
  )
}

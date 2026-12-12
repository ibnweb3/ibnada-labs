# Liquid Vault: ERC-4626-style Liquid Yield & LP Vaults on Cardano

Latte turns locked ADA and native LP tokens into liquid, transferable share tokens
(`SHARE`) whose redemption value rises as yield is harvested into the vault.
One parameterized validator (`liquid_vault`) powers both ADA yield vaults and
native token / LP vaults.

## Actors & Components

| Component | Role | Details |
|---|---|---|
| **Vault UTxO** | Custody + accounting | Held at `Script(own_policy)` (with optional stake credential for native ADA staking), authenticated by a 1-of-1 `VAULT` thread NFT. |
| **Share Token (`SHARE`)** | Liquid receipt token | Fungible token under `own_policy` minted on `Deposit`, burned on `Redeem`, freely transferable across wallets and DeFi. |
| **Strategist** | Harvests yield | A `Credential` in `VaultDatum` (supports `ContractsLibrary` `Smart wallet` via `contracts_library/authorization` withdraw-0). |
| **Settings** | Protocol governance | `ContractsLibrary` `Settings` UTxO read as a reference input (`pause_protocol`, `perf_fee_bps`, `exit_fee_bps`, `treasury`). |

## Share Math & Rounding

Virtual offsets (`virtual_shares = 1_000`, `virtual_assets = 1`) prevent
first-depositor inflation and division-by-zero:

- `preview_deposit(amount) = floor(amount * (total_shares + 1_000) / (accounted_assets + 1))`
- `preview_redeem(shares)  = floor(shares * (accounted_assets + 1) / (total_shares + 1_000))`
- `fee = ceil(base_amount * bps / 10_000)`

Rounding always favours the vault: minted shares round down, redeemed gross
assets round down, and protocol fees round up.

### Fee Caps & Batching

- Hard caps enforced on-chain: `perf_fee_bps <= 3_000` (30%), `exit_fee_bps <= 500` (5%).
- Exit and performance fees accumulate in `accrued_fees` inside the vault UTxO
  instead of emitting sub-min-ADA dust outputs on every redeem or harvest.
- Anyone can call `ClaimFees` to flush `accrued_fees` to `settings.treasury`
  once enough fees have accumulated.

## Lifecycle & Actions

1. **`InitVault` (Mint)**: Spends `seed_ref`, mints `1 VAULT` NFT, and locks an
   empty `VaultDatum` (`accounted_assets == 0`, `total_shares == 0`,
   `accrued_fees == 0`, `total_yield_harvested == 0`, `total_fees_paid == 0`) at
   `Script(own_policy)`.
2. **`Deposit { amount }` (Spend + `SyncShares` Mint)**: Requires
   `!pause_protocol` and `amount > 0`. Mints `shares_out`, increases
   `accounted_assets` by `amount`, and enforces the underlying balance grows by
   at least `amount`.
3. **`Redeem { shares }` (Spend + `SyncShares` Mint)**: **Always open, even when
   `pause_protocol == True`**, so depositors can never be locked in. Burns
   `shares`, deducts `gross` from `accounted_assets`, adds `exit_fee` to
   `accrued_fees`, and releases `gross - exit_fee` to the redeemer.
4. **`Harvest { yield_amount }` (Spend)**: Authorized by `strategist`
   (`VerificationKey` signature or `Script` withdraw-0). Requires
   `yield_amount > 0` (strategist can never reduce principal), adds `perf_fee`
   to `accrued_fees`, and adds `yield_amount - perf_fee` to `accounted_assets`,
   increasing the value of every outstanding `SHARE`.
5. **`ClaimFees` (Spend)**: Transfers `accrued_fees` to `settings.treasury` in
   an output carrying `InlineDatum(own_ref)` and resets `accrued_fees` to `0`.

## Security Properties

- **First-depositor donation defense**: Share pricing reads datum-tracked
  `accounted_assets` (never raw UTxO balance) plus virtual offsets, so
  unsolicited donations cannot inflate the share price to zero out later
  depositors.
- **Stake credential preservation**: Continuing vault outputs must match
  `own_input.output.address` verbatim, preventing stake-reward hijacking.
- **Double-satisfaction defense**: `ClaimFees` requires `InlineDatum(own_ref)` on
  the treasury output, binding one fee payout to one vault spend.
- **No reference script or share-token smuggling**: Vault UTxOs must have
  `reference_script == None` and `0` `SHARE` tokens.

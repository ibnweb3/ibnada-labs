# Latte — Liquid Yield & LP Vaults on Cardano

**ERC-4626–style composable yield vaults (`lADA` + `lLP`) powered by one reusable Aiken validator and IOG's `ContractsLibrary`.**

Team **IbnAdaLabs**: [@IbnWeb3](https://github.com/ibnweb3) (solo builder) · Cardano DevX Hackathon 2026

> Protocol Spec: [`spec/liquid_vault.md`](spec/liquid_vault.md) · Pitch Deck: [`docs/PITCH.pdf`](docs/PITCH.pdf) · Preprod Deployment: [`deployments/preprod.json`](deployments/preprod.json)

---

## The Problem

Every Cardano yield farm and DEX writes its own vault contract, each with its own datum, share math and payout rules. Wallets and lending markets need a custom adapter for every pool, and yield can't be chained cleanly in one transaction. Even modular stacks like SundaeSwap V4 tie vaults to one DEX's pools and routing. The AlphaGrowth Cardano DeFi audit shared by the hackathon organizers (data cut 13 Aug 2026) lists a unified vault standard among its 8 core gaps, and found no ERC-4626 equivalent among the 274 Cardano projects it inventoried.

Ethereum had the same problem until ERC-4626 (2022): one standard tokenized-vault interface. Integrate it once, and any lending market, router or wallet can use any compliant vault.

## What Latte Does

Latte brings an ERC-4626-style liquid vault to Cardano: one reusable Aiken validator ([`liquid_vault.ak`](on-chain/validators/liquid_vault.ak)), built on IOG's `ContractsLibrary`.

- **Deposit** ADA or any native token (such as a DEX LP token) and get liquid shares back (`lADA`, `lLP`). On Preprod the LP vault is tested with one demo LP token.
- **Hold or move** your shares. They are normal native tokens you can send, trade or post as collateral.
- **Earn:** each harvest adds net yield to the vault, so every share is worth more. On Preprod, a test harvest moved `lADA` from 1.000 to 1.225 ADA per share.
- **Withdraw any time,** even when new deposits are paused.
- **Compose:** no batcher in the way. Other contracts can swap, mint and deposit alongside Latte in one transaction, [proven on Preprod](https://preprod.cardanoscan.io/transaction/6cd111140869382e08ba5965a1464712bcba4b624b8421cb4b42ac9b7eaccbb1).

*On staking:* the ADA vault address carries a stake credential and the validator keeps it unchanged on every spend, so vault ADA can be delegated. On the current Preprod deployment that stake key is not registered or delegated yet, so the yield shown comes from Strategist harvests, not staking rewards.

**Try it:** https://latte-preprod.pages.dev (Cardano Preprod).

---

## Same-Transaction Multi-Protocol Composability

Like ERC-4626 on EVM, Latte's eUTxO validator is explicitly built so other Cardano protocols can compose with Vault spends in a **single atomic transaction** (DEX swaps, lending collateral locks, smart wallets, or multi-vault zaps):

- **Open inputs & outputs:** `liquid_vault` locates its own UTxO by `own_ref` (`find_input`) and its continuing state by its 1-of-1 `VAULT` thread NFT—never hardcoding transaction input/output counts or indices, and never restricting where minted `SHARE` tokens or redeemed assets go.
- **Policy-scoped mint checks:** Every action checks `tx.mint |> assets.tokens(own_policy)` rather than total transaction mints. Even during `Harvest` and `ClaimFees` (`mint_pairs == []`), external protocols in the same transaction can freely mint or burn their own LP, debt, or receipt tokens.
- **Open reference inputs & `withdraw-0` hooks:** Protocol governance (`ContractsLibrary` `Settings`) is read via `list.find` on `tx.reference_inputs` (so one `Settings` UTxO can serve multiple vault spends in one transaction), and `Harvest` supports `Script` strategists via `contracts_library/authorization` `withdraw-0`.
- **Double-satisfaction safety under batching:** `ClaimFees` binds each treasury payout output to `InlineDatum(own_ref)`, so sweeping multiple vaults into one transaction cannot satisfy two fee claims with a single payout.

**Live Preprod Composability Proof — 1-Transaction Multi-Protocol Zap:**
[`6cd111140869382e08ba5965a1464712bcba4b624b8421cb4b42ac9b7eaccbb1`](https://preprod.cardanoscan.io/transaction/6cd111140869382e08ba5965a1464712bcba4b624b8421cb4b42ac9b7eaccbb1)
In **one Cardano Preprod transaction**, [`composeMultiVaultDepositParts`](off-chain/src/vault.ts) simultaneously:
- Deposited `2 ADA` into **`lADA`** -> minted `1,632,652,957` share units
- Deposited `50 MIN_ADA_USDC_LP` into **`lLP`** -> minted `45,795` share units
- Minted `1` external `LATTE_ZAP_RECEIPT` native token (`76dbc9bd…5054`)
- Shared **1 deduplicated `Settings` reference input** and routed every newly minted asset into one combined recipient UTxO (`addr_test1qp5e…nl5`).

---

## Live Cardano Preprod Deployment

All contracts and 17 `liquidVault` lifecycle transactions are confirmed on **Cardano Preprod** (full JSON record in [`deployments/preprod.json`](deployments/preprod.json)).

### Contracts & On-Chain Addresses

| Component | Script Hash / Policy ID | Address / Explorer Link |
|---|---|---|
| **`liquid_vault.liquid_vault.spend`** | `31d736298907a5021b2bc84e1dd6ee0ece01f4998da006acec05e061` | Parameterized validator (`on-chain/validators/liquid_vault.ak`) |
| **`ContractsLibrary` `Settings`** | `691d8819629b2a002f877a9f7941a9584ca67b439f9732726d5c42d5` | [`addr_test1wp53mzqev2dj5qp0saaf772p49vyefnmgw0ewvnjd4wy94gs2neey`](https://preprod.cardanoscan.io/address/addr_test1wp53mzqev2dj5qp0saaf772p49vyefnmgw0ewvnjd4wy94gs2neey) |
| **`ContractsLibrary` `Smart wallet` Treasury** | `ef2fc53a463998885ad49fbf7db221e4beb884df158b98cc7fb115f1` | [`addr_test1wrhjl3f6gcue3zz66j0m7ldjy8jtawyymu2chxxv07c3tug2elarw`](https://preprod.cardanoscan.io/address/addr_test1wrhjl3f6gcue3zz66j0m7ldjy8jtawyymu2chxxv07c3tug2elarw) |
| **ADA Vault (`lADA`)** | [`fa95c14b61245ff10faa9cc0d0e9a1022e5bfa1b738b5ceb14a1d4d1`](https://preprod.cardanoscan.io/tokenPolicy/fa95c14b61245ff10faa9cc0d0e9a1022e5bfa1b738b5ceb14a1d4d1) | [`addr_test1zrafts2tvyj9lug042wvp58f5ypzukl6rdeckh8tzjsaf5gk4g9clnd3ahkmmrgy8wnjgkatp3wr4qvea73yj4hl22qs3lxhsz`](https://preprod.cardanoscan.io/address/addr_test1zrafts2tvyj9lug042wvp58f5ypzukl6rdeckh8tzjsaf5gk4g9clnd3ahkmmrgy8wnjgkatp3wr4qvea73yj4hl22qs3lxhsz) |
| **Liquid LP Vault (`lLP` / `MIN_ADA_USDC_LP`)** | [`ddc6b94932ed4d558372f0fea24c37f997113a9ee7fcf44e6b141719`](https://preprod.cardanoscan.io/tokenPolicy/ddc6b94932ed4d558372f0fea24c37f997113a9ee7fcf44e6b141719) | [`addr_test1zrwudw2fxtk564vrwtc0agjvxluewyf6nmnleazwdv2pwxgk4g9clnd3ahkmmrgy8wnjgkatp3wr4qvea73yj4hl22qsfk73qe`](https://preprod.cardanoscan.io/address/addr_test1zrwudw2fxtk564vrwtc0agjvxluewyf6nmnleazwdv2pwxgk4g9clnd3ahkmmrgy8wnjgkatp3wr4qvea73yj4hl22qsfk73qe) |
| **Smart Wallet Config `Settings`** | `f8557a97f1ef2370719e9ffab4556b81f275a9b25d9df751dc678e6d` | [`addr_test1wru9275h78hjxur3n60l4dz4dwqlyadfkfwema63m3ncumg9axp7q`](https://preprod.cardanoscan.io/address/addr_test1wru9275h78hjxur3n60l4dz4dwqlyadfkfwema63m3ncumg9axp7q) |
| **Protocol Treasury Payout Address** | — | [`addr_test1qrr6nrquupm8gqt3ldtuzndcxejx2nt4dec0e6zrjhsxtagk4g9clnd3ahkmmrgy8wnjgkatp3wr4qvea73yj4hl22qs8ps0m5`](https://preprod.cardanoscan.io/address/addr_test1qrr6nrquupm8gqt3ldtuzndcxejx2nt4dec0e6zrjhsxtagk4g9clnd3ahkmmrgy8wnjgkatp3wr4qvea73yj4hl22qs8ps0m5) |

### Confirmed Preprod Proof (17 Transactions)

| Flow | Step | Transaction |
|---|---|---|
| **Settings** | Launch `VaultProtocolSettings` (`10%` perf / `0.25%` exit) | [`3922cfc3…dc62`](https://preprod.cardanoscan.io/transaction/3922cfc36b5989cea97632ac8a791de5ebb734d23f23887e7cc06abbc4d7dc62) |
| **Smart Wallet** | Mint treasury + register `SpendingLimit` & `FeeCap` | [`e1d74f8f…9257`](https://preprod.cardanoscan.io/transaction/e1d74f8f1f2a8e2e884ec85ed2f10df163ac7a3c682814982768a1db8c419257) |
| **Smart Wallet** | Deposit 5 ADA reserve into Smart Wallet | [`71919ece…71162`](https://preprod.cardanoscan.io/transaction/71919ece9ed4816ccf4246970878e0703cab3196b0697336d67a4122f6e71162) |
| **Smart Wallet** | Spend 2 ADA authorized by `withdraw-0` policy scripts | [`bb0336fb…a1ec`](https://preprod.cardanoscan.io/transaction/bb0336fb7bc8ad0a5b15886bb83c4eaf8ec84976c523ae599e8230e10682a1ec) |
| **`lADA` Vault** | `InitVault` at a script address with a stake credential | [`b12edd5b…9e06`](https://preprod.cardanoscan.io/transaction/b12edd5b793ba13a2f75e44c3c70f4072692e68bfaebd78ee5547a7113bd9e06) |
| **`lADA` Vault** | `Deposit` 20 ADA -> mint liquid `lADA` shares | [`6659e07a…9314`](https://preprod.cardanoscan.io/transaction/6659e07a82746e191aef53f2b5beeaf660450959f5fa4271e1962ead815f9314) |
| **`lADA` Vault** | Transfer half of `lADA` shares from User 1 to User 2 | [`6a577f4b…1797`](https://preprod.cardanoscan.io/transaction/6a577f4b7927cac91dc207846af7e6412a982b298fbc55ddca71922df1811797) |
| **`lADA` Vault** | `Harvest` +5 ADA test harvest paid by strategist (share price `1.000` -> `1.224999` ADA) | [`8be9df01…fc65`](https://preprod.cardanoscan.io/transaction/8be9df011dc49b8b32c02955fc7d1e716d8b2ea1b558480a01f4b8d1fd94fc65) |
| **`lADA` Vault** | User 2 `Redeem` transferred `lADA` (gets principal + yield) | [`5c132065…748f`](https://preprod.cardanoscan.io/transaction/5c1320652d90f62011f9c73583cefd70794b58e9b8fd4855b173bb7146c2748f) |
| **`lADA` Vault** | `ClaimFees` (`0.530625` ADA) with `InlineDatum(own_ref)` | [`ace2e984…d2db`](https://preprod.cardanoscan.io/transaction/ace2e9844dbaa2caf7d85fd6de5a7b83738ba35b745f1b63796668522058d2db) |
| **`lLP` Vault** | Mint demo `MIN_ADA_USDC_LP` underlying tokens | [`1eb859c2…bfdc`](https://preprod.cardanoscan.io/transaction/1eb859c2f0997c7d8143a466a13cb08c8cab54f68d6adad877cc6d09f9fdbfdc) |
| **`lLP` Vault** | `InitVault` for `MIN_ADA_USDC_LP` | [`a0461f42…3bd8`](https://preprod.cardanoscan.io/transaction/a0461f4263bfcfffec0c360a2ac5a9f478bd295384d78c7399e41812bb4d3bd8) |
| **`lLP` Vault** | `Deposit` `1,000` LP -> mint liquid `lLP` shares | [`2660692f…d441`](https://preprod.cardanoscan.io/transaction/2660692f3c3e3a5238673c84ac17f886cc7d08d1dc897b69960837a33a5fd441) |
| **`lLP` Vault** | `Harvest` +100 LP test harvest paid by strategist (share price `1.000` -> `1.089910` LP) | [`d6c74c0f…ff4`](https://preprod.cardanoscan.io/transaction/d6c74c0f11d0c2879c4a2e5323663a8a09a5e66360f4512abd768aa0e1c03ff4) |
| **`lLP` Vault** | User 1 `Redeem` half of `lLP` shares | [`a59cbcf8…9630`](https://preprod.cardanoscan.io/transaction/a59cbcf87defa63907c9050db1a94cf845e254faa72103bffb88c80605589630) |
| **`lLP` Vault** | `ClaimFees` (`12` LP) with `InlineDatum(own_ref)` | [`6b9951e1…01b4`](https://preprod.cardanoscan.io/transaction/6b9951e1369efc1f45625cd6d3608fd165aadb686fd49a82444dfb361bac01b4) |
| **Composability** | **Atomic Zap**: Deposit `lADA` + `lLP` + foreign receipt mint in 1 tx | [`6cd11114…cbb1`](https://preprod.cardanoscan.io/transaction/6cd111140869382e08ba5965a1464712bcba4b624b8421cb4b42ac9b7eaccbb1) |

---

## Security Invariants & Audit Hardening

Designed with adversarial audit defense first (`30` unit + attack + composability tests in [`liquid_vault.ak`](on-chain/validators/liquid_vault.ak)):

- **First-depositor inflation defense:** Share math prices against datum-tracked `accounted_assets` (never raw UTxO balances) plus ERC-4626 virtual offsets (`virtual_shares = 1_000`, `virtual_assets = 1`). Sending an unsolicited 10,000 ADA donation to the vault UTxO cannot manipulate the share rate (`attack_first_depositor_donation_inflation_blocked`).
- **Vault-favouring rounding:** Deposited shares round down, redeemed underlying rounds down, and protocol fees round up (`ceil_bps`), blocking deposit/redeem rounding loops.
- **No pause freeze:** `Redeem` ignores `Settings.pause_protocol`, so withdrawals stay open while deposits are paused.
- **Principal protection:** `Harvest` strictly requires `yield_amount > 0` (`strategist` can add net yield, never extract principal).
- **Hard on-chain fee bounds:** `vault_settings.ak` enforces `perf_fee_bps <= 3_000` (`30%`) and `exit_fee_bps <= 500` (`5%`) regardless of compromised governance keys.
- **No min-ADA dust trap or double satisfaction:** Fees accumulate inside `accrued_fees` in the vault datum and flush via `ClaimFees` only when tagged with `InlineDatum(own_ref)`.
- **No stake hijacking or script smuggling:** Continuing vault outputs must match `own_input.output.address` (keeping stake credentials intact), hold `0` `SHARE` tokens, and carry `reference_script == None`.

**Verified test coverage:**
- **On-chain (`just test-on-chain`):** **30 checks passed, 0 errors, 0 warnings** (`30` unit, adversarial, and same-tx composability tests in `liquid_vault.ak`).
- **Off-chain (`just test-off-chain`):** **11 unit tests passed** (`vault.test.ts`). `just test` then starts a local Yaci DevKit devnet and runs the end-to-end suite (`vault.integration.test.ts`): ADA and LP vault lifecycles, a Smart Wallet treasury spend, and redeems while paused.

**Trust assumptions and known limits:**
- **Settings admin key** can change fees (only within the 30% / 5% caps), change the treasury address, and pause new deposits. It cannot move deposited funds or change a vault's strategist, and pausing never blocks withdrawals (but see "Settings must exist" below).
- **Strategist** can only add yield (`Harvest` requires `yield_amount > 0` and the vault balance to grow by it). It cannot withdraw anything.
- **`ClaimFees`** can be triggered by anyone, but the fees can only go to the Settings treasury, tagged with the vault input's reference.
- **One UTxO per vault:** actions on the same vault are sequential (one per block). This limits throughput; it does not put funds at risk.
- **Extra tokens:** someone can attach unrelated tokens to the vault output in their own transaction. That costs them, does not affect share math, and the next transaction can drop them.
- **Settings must exist:** every vault action reads the Settings reference input (for fees and the treasury). ContractsLibrary lets the Settings admin close Settings and burn its NFT; if that happened, vault actions including `Redeem` would fail. Planned fix: `Redeem` falls back to the maximum exit fee (5%) when Settings is absent, so it never depends on Settings, and the admin key moves to an M-of-N Smart Wallet.
- **Audit status:** not externally audited yet. ContractsLibrary v0.2.0 is itself marked pre-audit.

---

## Competitive Positioning: Latte vs. SundaeSwap V4

| Dimension | SundaeSwap V4 | Latte |
|---|---|---|
| **Scope** | DEX-native modular pools + curated managed vaults tied to Sundae's router & scooper flow | **DEX-agnostic, open ERC-4626–style vault layer** usable for any Cardano native asset |
| **Execution & Composability** | Two-step routing & optional scooper/batcher order execution | **Direct permissionless eUTxO** — any aggregator, lending market, or `Smart wallet` can spend the vault, mint/burn shares, and run another validator in **one atomic tx** (proven live in [`6cd11114…cbb1`](https://preprod.cardanoscan.io/transaction/6cd111140869382e08ba5965a1464712bcba4b624b8421cb4b42ac9b7eaccbb1)) |
| **Underlying Support** | Sundae V4 pool reserves & liquidity modules | ADA (`lADA`) or **any Cardano native token** (such as DEX LP tokens; tested on Preprod with a demo LP token) |
| **Governance & Treasury** | Protocol-specific configuration | Built natively on IOG **`ContractsLibrary`** (`Settings` reference UTxO + `Smart wallet` `SpendingLimit` & `FeeCap` treasury) |
| **Role in Stack** | Competes for DEX-managed yield curation | Neutral vault wrapper that lending markets, treasuries, and wallets integrate once—able to wrap any native DEX LP token (including Sundae V4 LP) |

*Why direct eUTxO matters (and how we handle concurrency):* Mandatory off-chain batcher/scooper queues prevent single-transaction DeFi chaining. Because `liquid_vault` keeps inputs, outputs, and foreign mints open, aggregators get true 1-tx atomic execution at the base layer—while Cardano mempool tx-chaining and optional off-chain batching can sit on top for high-throughput retail traffic without locking out integrators.

---

## Business Model & Economics

Proven **Yearn / Beefy** take-rate aligned with depositors and settled entirely on-chain:

- **10% Performance Fee (`perf_fee_bps = 1_000`):** Charged strictly on newly harvested yield (`Harvest`)—Latte earns only when depositors earn.
- **0.25% Exit Fee (`exit_fee_bps = 25`):** Charged on withdrawal (`Redeem`) to discourage mercenary deposit/withdraw farming around harvests.
- **Zero-trust settlement:** Both fees accrue inside `VaultDatum.accrued_fees` and flush via permissionless `ClaimFees` straight into Latte's `ContractsLibrary` `Smart wallet` treasury (`SpendingLimit` + `FeeCap` enforced).

| Illustrative Protocol TVL | Assumed Blended Gross APY | Annual Gross Yield | 10% Performance Fee Revenue |
|---|---|---|---|
| **5,000,000 ADA** | 5.0% | 250,000 ADA | **25,000 ADA / yr** (+ exit fees) |
| **25,000,000 ADA** | 5.0% | 1,250,000 ADA | **125,000 ADA / yr** (+ exit fees) |
| **100,000,000 ADA** | 5.0% | 5,000,000 ADA | **500,000 ADA / yr** (+ exit fees) |

*Note: All live protocol figures today are from Cardano Preprod testnet deployments (`lADA` TVL `14.25 ADA`, `lLP` TVL `596 LP`); Latte has zero mainnet TVL yet. Mainnet launch requires an external audit of `liquid_vault.ak`, DEX-specific keeper adapters (Minswap / Sundae / Splash), and transitioning `Settings` / `Smart wallet` from single-key admin to an M-of-N multisig.*

---

## Quick Start

### 1. Run the Live Preprod Web App (One Command)

```bash
just frontend
```

Opens the Vite React + MeshJS dashboard connected directly to Cardano Preprod via Vite's built-in `/koios-api` proxy (**no API key required**; includes optional Demeter / Blockfrost key switching, CIP-30 wallet connect for Deposit / Send Shares / Harvest / Redeem, 5-metric Vault Score, P&L share cards, ADA/USD toggle, and rate alerts).

### 2. Build & Test Everything

```bash
just build             # Compile Aiken validators + bundle blueprint into off-chain MeshJS SDK
just test-on-chain     # Run all 30 Aiken unit, adversarial, and composability checks
just test-off-chain    # Run all 11 MeshJS TypeScript SDK unit tests
just build-frontend    # Typecheck and build the production Vite bundle
just test-integration  # Run Yaci DevKit E2E integration tests (Docker + Linux/macOS/WSL)
```

*(Note on Windows PowerShell: ensure Git Bash `sh` is on `PATH` when invoking `just` recipes.)*

### 3. Re-run Live Preprod Vault Flows (Funded Preprod Wallet)

Configure `off-chain/.env.local` from `off-chain/.env.example`, then run:

```bash
just -f off-chain/Justfile vault-info     # Show account addresses and ADA balances
just -f off-chain/Justfile vault-prove    # Deploy Settings, Smart Wallet, lADA & lLP full round trips
just -f off-chain/Justfile vault-compose  # Submit 1-tx atomic multi-vault deposit + foreign mint
```

---

## Pre-existing Code We Build On

Only the code listed under "our work" was written during the hackathon.

- **Scaffold:** the first commit is the project generated by [`cardano-init`](https://github.com/input-output-hk/cardano-init) (`--contracts-library`), including the Justfiles, devnet setup and `blueprint/`.
- **IOG [ContractsLibrary](https://github.com/input-output-hk/contracts-library)** (Apache-2.0, Aiken + `@contracts-library/meshjs`): the Settings contract, the Smart Wallet with its SpendingLimit / FeeCap withdraw-0 policies, and `contracts_library/authorization`. We use them as dependencies and do not modify them.
- **Libraries:** Aiken stdlib, MeshJS, Yaci DevKit, React, Vite.
- **Our work:** `on-chain/validators/liquid_vault.ak`, `on-chain/lib/vault_settings.ak` and their tests; the off-chain SDK, CLI and tests in `off-chain/src/`; the web app in `frontend/`; the preprod deployment in `deployments/`; `spec/liquid_vault.md`; and the pitch.

## Repository Structure

```
ibnada-labs/
├── Justfile                  # Top-level build, test, integration, and frontend commands
├── blueprint/plutus.json     # Compiled CIP-57 Plutus V3 blueprint
├── deployments/preprod.json  # Live Preprod addresses, policy IDs, and all verified tx hashes
├── docs/PITCH.pdf            # 8-slide hackathon pitch deck
├── spec/liquid_vault.md      # Protocol math, lifecycle, and security specification
├── on-chain/                 # Aiken validators (liquid_vault.ak, vault_settings.ak)
├── off-chain/                # TypeScript + MeshJS + @contracts-library/meshjs SDK & CLI
├── devnet/                   # Yaci DevKit local devnet runner
└── frontend/                 # Vite + React 19 consumer DeFi web app
```

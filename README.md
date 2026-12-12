# Latte

**Push your code. Grab a latte. Come back to proof.**

Latte runs Cardano test suites for you: paste a repo, Latte runs `just test`
in a clean, sealed container with a warmed-up devnet, and hands back a signed
receipt you can check on chain. Plans are paid as a **tab**: the price streams
to Latte second by second, and you can close the tab at any time and get the
unused part back.

Team **IbnAdaLabs**: [ibnweb3](https://github.com/ibnweb3) (solo builder).

> Status (Dec 12): the tab contract is built, tested and deployed on preprod.
> The [runner](runner/README.md) runs a repo's `just test` in a sealed
> container with no internet. Receipts, website and agent tools are in progress.

## Deployed on preprod

| What | Value |
|---|---|
| Validator | `tab.tab.spend` (spec: [`spec/tab.md`](spec/tab.md), code: [`on-chain/validators/tab.ak`](on-chain/validators/tab.ak)) |
| Script hash | `e7b1b4e24bacd388d60b4ee88a7f9b5ae7a16f9436a8e47b83c06d0a` |
| Script address | [`addr_test1wrnmrd8zfwkd8zxkpd8w3znlnddw0gt0jsm23erms0qx6zs9fpcvn`](https://preprod.cardanoscan.io/address/addr_test1wrnmrd8zfwkd8zxkpd8w3znlnddw0gt0jsm23erms0qx6zs9fpcvn) |
| Parameters | operator key hash `c7a98c1ce076740171fb57c14db83664654d756e70fce84395e065f5`, payout to that key's address |

The tab adds no minting policy, so there is no policy ID. Full record:
[`deployments/preprod.json`](deployments/preprod.json).

**A real round trip on preprod** (10 ADA tab, streaming over 60 minutes):

| Step | Transaction | What happened |
|---|---|---|
| Open | [`b4a23e76…d299`](https://preprod.cardanoscan.io/transaction/b4a23e7686cb6637106d92080198d923226d70ffa354dc062bf2ce840633d299) | The subscriber locks 10 ADA at the tab address. |
| Draw | [`c5c0f2d7…99f7`](https://preprod.cardanoscan.io/transaction/c5c0f2d77096fc26e68af8831485925738abeaf5605a6cd22e16b1271b7a99f7) | About 4 minutes in, Latte draws the 0.616666 ADA that has streamed; 9.383334 ADA stays locked. |
| Close | [`c0549e9c…9dff`](https://preprod.cardanoscan.io/transaction/c0549e9c154c4d4312bcbe0a496995bff2effaa1ed4a5c4a1870b94bbe649dff) | The subscriber closes early. Latte had earned 0.722222 ADA more; its payout is raised to the 1.5 ADA minimum an output must hold, and the subscriber gets 7.883334 ADA back. |

Rerun it yourself with a funded preprod wallet (see `off-chain/.env.example`):

```bash
just -f off-chain/Justfile tab-prove
```

### How the tab works

A tab is a [contracts-library](https://github.com/input-output-hk/contracts-library)
**linear vesting** UTxO: same datum, and Latte's draws go through the
library's own `validate_claim`. The library only lets the locker recover funds
after the schedule ends, so the `tab` validator adds one action, **Close**: the
subscriber can end the tab at any time and Latte gets exactly what has
streamed. Close reads the transaction's *upper* time bound, so a subscriber
cannot backdate a close to pay less, and each payout is tagged with its own
tab's output reference, so one payout cannot pay for two tabs. Both attacks
have tests.

## Architecture

```
ibnada-labs/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents (CLAUDE.md imports it)
├── on-chain/                   # Aiken
├── off-chain/                  # MeshJS (TypeScript)
├── devnet/                     # Yaci DevKit (TypeScript)
├── blueprint/                  # CIP-57 Plutus blueprint (drop or build plutus.json here)
├── spec/                       # Protocol specification (plain Markdown)
└── README.md
```

## Quick Start

```bash
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Build the blueprint, then run every component's tests in order
just clean    # Remove build artifacts
```

## Development

`build`, `test`, and `clean` run from the top level. Some components also expose a long-running `dev` — a watch mode, a local devnet, or a REPL. Not every component has one (it's optional), so check with `just -f <dir>/Justfile --list` and run it directly, e.g. `just -f <dir>/Justfile dev`.

When a component provisions a local devnet, its `dev` writes the connection details into `.env` and the off-chain component connects to it automatically; with no local devnet it falls back to Demeter's Blockfrost-compatible API (needs `DEMETER_API_KEY`). You never wire this by hand — it follows the presence of `INDEXER_URL` in `.env`.

## On-chain: Aiken

The `on-chain/` directory contains the smart contract logic written in Aiken.

```bash
just build-on-chain
just test-on-chain
```

## Off-chain: MeshJS

The `off-chain/` directory contains the transaction building and submission logic written in TypeScript.

```bash
just build-off-chain
just test-off-chain
```

## contracts-library (beta)

The gift card is gated by a **Settings** instance from IOG's [contracts-library](https://github.com/input-output-hk/contracts-library): while its `pause_protocol` flag is `true`, no gift card can be redeemed. The Settings validator ships precompiled in `@contracts-library/meshjs`, so it isn't in `blueprint/plutus.json`. Drive it from the off-chain component, launching Settings before creating any gift card:

```bash
just -f off-chain/Justfile settings-init          # launch Settings (unpaused); saves settings.json
just -f off-chain/Justfile create <name> <lovelace>
just -f off-chain/Justfile pause                  # redeeming now fails
just -f off-chain/Justfile unpause
just -f off-chain/Justfile redeem <create-tx-hash>
```

The library is pre-release and not audited: its behavior and script hashes may change between v0.x versions.

## Devnet: Yaci DevKit

The `devnet/` directory runs a local throwaway chain via Yaci DevKit. `just test-integration` spins it up, runs an integration smoke test, and tears it down; `just -f devnet/Justfile dev` starts a persistent devnet that off-chain components connect to automatically (via `.env`).

```bash
just test-integration
```

## Network

The active network is controlled by a single variable — `CARDANO_NETWORK` in [`.env`](.env) — which every component reads at runtime. This project is generated for **preview**:

```bash
CARDANO_NETWORK=preview
```
To target a different network, edit that one line to `preview`, `preprod`, or `mainnet` and re-run your component's `just` task. Public networks also require a [Demeter](https://demeter.run) API key for that network (`DEMETER_API_KEY`) — set it alongside `CARDANO_NETWORK` in `.env`.

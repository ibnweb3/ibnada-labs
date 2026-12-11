import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";

import {
  deserializeAddress,
  MeshWallet,
  type NetworkInput,
  output,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import type { Credential } from "@contracts-library/meshjs";

import { hasBundledBlueprint } from "./contract.js";
import {
  type ChainProvider,
  createProvider,
  type GiftCardEnv,
  loadEnv,
  resolveNetwork,
  topupOnDevnet,
  waitForTx,
} from "./node.js";
import { chainTime } from "./settings.js";
import {
  closeTabParts,
  drawTabParts,
  openTabParts,
  owedOnClose,
  tabDatum,
  tabDatumFromUtxo,
  MIN_UTXO_LOVELACE,
  tabScript,
  type TabConfig,
  type TabScript,
} from "./tab.js";

// Deploy and prove Latte's tab on a real chain (preprod via Demeter, or a
// local devnet when INDEXER_URL is set in ../.env).
//
//   npx tsx src/tab-cli.ts info    # tab address for this wallet, balances
//   npx tsx src/tab-cli.ts prove   # open -> draw -> close, with real txs
//
// One mnemonic, two accounts: account 0 is Latte (the operator: it draws and
// receives the payout), account 1 is a subscriber. `prove` funds the
// subscriber from account 0 when it needs ada, so only account 0 needs test
// ada from the faucet. The results go to ../deployments/<network>.json.

// Mesh's HTTP error formatter checks `instanceof XMLHttpRequest`, a browser
// global. In Node a request that fails with no response (a dropped connection)
// then crashes with "XMLHttpRequest is not defined" and hides the real error.
// An empty stand-in lets the real network error through.
const g = globalThis as { XMLHttpRequest?: unknown };
g.XMLHttpRequest ??= class {};

const DEPLOYMENTS_DIR = "../deployments";
const ADA = 1_000_000n;

/** The round trip: a 10 ADA tab streaming over 60 minutes, closed early. */
const PROVE_TOTAL = 10n * ADA;
const PROVE_PERIOD_MS = 60 * 60_000;
/** How long to let the tab stream before each step. */
const WAIT_BEFORE_DRAW_MS = 3 * 60_000;
const WAIT_BEFORE_CLOSE_MS = 2 * 60_000;
/** Close is valid until this long after the chain tip (its "now"). */
const CLOSE_WINDOW_MS = 90_000;

type Accounts = {
  env: GiftCardEnv;
  provider: ChainProvider;
  network: NetworkInput;
  latte: MeshWallet;
  subscriber: MeshWallet;
  latteAddress: string;
  subscriberAddress: string;
};

function keyCredential(address: string): Credential {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key hash.`);
  return { kind: "key", hash: pubKeyHash };
}

async function connect(): Promise<Accounts> {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Run `just build` at the project root first.");
  }
  const loaded = loadEnv();
  if (!loaded.ok) {
    throw new Error(
      `Missing configuration: ${loaded.missing.join(", ")}. ` +
        "Put secrets in off-chain/.env.local (see .env.example).",
    );
  }
  const env = loaded.env;
  // One provider object for both wallets and every build (shared UTxO cache).
  const provider = createProvider(env.provider);
  const wallet = (accountIndex: number) =>
    new MeshWallet({
      networkId: env.networkId,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: env.mnemonic },
      accountIndex,
    });
  const latte = wallet(0);
  const subscriber = wallet(1);
  await Promise.all([latte.init(), subscriber.init()]);
  return {
    env,
    provider,
    network: await resolveNetwork(env, provider),
    latte,
    subscriber,
    latteAddress: await latte.getChangeAddress(),
    subscriberAddress: await subscriber.getChangeAddress(),
  };
}

function tabConfig(a: Accounts): TabConfig {
  return {
    operator: keyCredential(a.latteAddress),
    payoutAddress: a.latteAddress,
    networkId: a.env.networkId,
  };
}

async function lovelaceAt(provider: ChainProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  let sum = 0n;
  for (const u of utxos) {
    for (const a of u.output.amount) if (a.unit === "lovelace") sum += BigInt(a.quantity);
  }
  return sum;
}

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

function deploymentPath(network: string): string {
  return `${DEPLOYMENTS_DIR}/${network}.json`;
}

function saveRecord(network: string, record: Record<string, unknown>): void {
  mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  const path = deploymentPath(network);
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};
  writeFileSync(path, `${JSON.stringify({ ...previous, ...record }, null, 2)}\n`);
}

function scriptRecord(script: TabScript, config: TabConfig) {
  return {
    validator: "tab.tab.spend",
    scriptHash: script.hash,
    scriptAddress: script.address,
    parameters: {
      operator: config.operator,
      payoutAddress: config.payoutAddress,
    },
  };
}

async function info(): Promise<void> {
  const a = await connect();
  const config = tabConfig(a);
  const script = tabScript(config);
  console.log(`Network:            ${a.env.network}`);
  console.log(`Latte (account 0):  ${a.latteAddress}`);
  console.log(`  balance:          ${ada(await lovelaceAt(a.provider, a.latteAddress))}`);
  console.log(`Subscriber (acct 1): ${a.subscriberAddress}`);
  console.log(`  balance:          ${ada(await lovelaceAt(a.provider, a.subscriberAddress))}`);
  console.log(`Tab script hash:    ${script.hash}`);
  console.log(`Tab address:        ${script.address}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function submit(
  a: Accounts,
  label: string,
  build: () => Promise<{ sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }>,
  waitAddress: string,
): Promise<string> {
  // Build and sign can fail on a dropped connection; retry them. Submit is not
  // retried blindly: a timeout there may still have reached the chain.
  let built: Awaited<ReturnType<typeof build>> | undefined;
  for (let attempt = 1; built === undefined; attempt++) {
    try {
      built = await build();
      await built.sign();
    } catch (err) {
      built = undefined;
      if (attempt >= 4) throw err;
      console.log(`  ${label}: build failed (${err instanceof Error ? err.message : err}); retrying...`);
      await sleep(5000 * attempt);
    }
  }
  await built.submit();
  console.log(`  ${label}: submitted ${built.txHash}, waiting for it on chain...`);
  await waitForTx(a.provider, built.txHash, waitAddress, 600_000);
  return built.txHash;
}

async function closeTab(
  a: Accounts,
  builder: TxBuilder,
  script: TabScript,
  config: TabConfig,
  tab: UTxO,
): Promise<{ closeTx: string; latteShare: bigint; held: bigint }> {
  const datum = tabDatumFromUtxo(tab);
  const closeUntil = (await chainTime(a.provider)) + CLOSE_WINDOW_MS;
  const held = BigInt(tab.output.amount.find((x) => x.unit === "lovelace")!.quantity);
  const latteShare = owedOnClose(datum, held, closeUntil);
  const closeTx = await submit(
    a,
    "close",
    () =>
      builder.build(
        closeTabParts({
          script,
          payoutAddress: config.payoutAddress,
          tabUtxo: tab,
          datum,
          validUntil: closeUntil,
        }),
        { payer: a.subscriber },
      ),
    a.subscriberAddress,
  );
  // What actually leaves the tab for Latte: the share, raised to the min-UTxO
  // floor when it is smaller (closeTabParts does the same).
  const paid = latteShare === 0n ? 0n : latteShare > MIN_UTXO_LOVELACE ? latteShare : MIN_UTXO_LOVELACE;
  return { closeTx, latteShare: paid, held };
}

/** Close every open tab this subscriber has at the tab address. */
async function closeOpenTabs(): Promise<void> {
  const a = await connect();
  const config = tabConfig(a);
  const script = tabScript(config);
  const builder = new TxBuilder({ network: a.network, provider: a.provider });
  const network = a.env.provider.kind === "yaci" ? "devnet" : a.env.network;
  const mine = keyCredential(a.subscriberAddress).hash;
  const tabs = (await a.provider.fetchAddressUTxOs(script.address)).filter((u) => {
    try {
      const d = tabDatumFromUtxo(u);
      return d.locker.kind === "key" && d.locker.hash === mine;
    } catch {
      return false;
    }
  });
  if (tabs.length === 0) {
    console.log("No open tabs for this subscriber.");
    return;
  }
  for (const tab of tabs) {
    const { closeTx, latteShare, held } = await closeTab(a, builder, script, config, tab);
    saveRecord(network, {
      close: {
        tx: closeTx,
        latteShareLovelace: latteShare.toString(),
        refundedLovelace: (held - latteShare).toString(),
      },
    });
    console.log(`  close  ${closeTx}  (Latte got ${ada(latteShare)}, subscriber got ${ada(held - latteShare)} back)`);
  }
}

async function prove(): Promise<void> {
  const a = await connect();
  const config = tabConfig(a);
  const script = tabScript(config);
  const builder = new TxBuilder({ network: a.network, provider: a.provider });
  const network = a.env.provider.kind === "yaci" ? "devnet" : a.env.network;

  console.log(`Tab address: ${script.address}`);
  saveRecord(network, { ...scriptRecord(script, config), deployedAt: new Date().toISOString() });

  // Devnet only: fund Latte from the faucet. On preprod, use the public faucet.
  if (await topupOnDevnet(a.provider, a.latteAddress, "1000")) {
    console.log("Funded Latte from the devnet faucet.");
  }

  // 0. Fund the subscriber from Latte if it cannot pay for a tab + fees.
  const needed = PROVE_TOTAL + 5n * ADA;
  if ((await lovelaceAt(a.provider, a.subscriberAddress)) < needed) {
    const latteBalance = await lovelaceAt(a.provider, a.latteAddress);
    if (latteBalance < needed + 5n * ADA) {
      throw new Error(
        `Latte (account 0, ${a.latteAddress}) holds ${ada(latteBalance)}; ` +
          `it needs about ${ada(needed + 5n * ADA)}. Get test ada from the faucet.`,
      );
    }
    await submit(
      a,
      "fund subscriber",
      () =>
        builder.build([output({ address: a.subscriberAddress, value: { lovelace: needed } })], {
          payer: a.latte,
        }),
      a.subscriberAddress,
    );
  }

  // 1. Open: the subscriber locks 10 ADA streaming to Latte over 60 minutes.
  const start = await chainTime(a.provider);
  const datum = tabDatum({
    operator: config.operator,
    subscriber: keyCredential(a.subscriberAddress),
    totalLovelace: PROVE_TOTAL,
    startTime: start,
    periodMs: PROVE_PERIOD_MS,
  });
  const openTx = await submit(
    a,
    "open",
    () => builder.build(openTabParts(script, datum), { payer: a.subscriber }),
    script.address,
  );
  saveRecord(network, { open: { tx: openTx, totalLovelace: PROVE_TOTAL.toString(), startTime: start } });
  const findTab = async (txHash: string): Promise<UTxO> => {
    const utxo = (await a.provider.fetchUTxOs(txHash)).find(
      (u) => u.output.address === script.address,
    );
    if (!utxo) throw new Error(`No tab output in ${txHash}.`);
    return utxo;
  };
  let tab = await findTab(openTx);
  const onChainDatum = tabDatumFromUtxo(tab);

  // 2. Draw: after a few minutes, Latte takes what has streamed.
  console.log(`Letting the tab stream for ${WAIT_BEFORE_DRAW_MS / 60_000} minutes...`);
  await sleep(WAIT_BEFORE_DRAW_MS);
  const drawFrom = await chainTime(a.provider);
  const drawn = owedOnClose(onChainDatum, PROVE_TOTAL, drawFrom);
  const drawTx = await submit(
    a,
    "draw",
    () =>
      builder.build(drawTabParts({ script, tabUtxo: tab, datum: onChainDatum, validFrom: drawFrom }), {
        payer: a.latte,
      }),
    script.address,
  );
  saveRecord(network, { draw: { tx: drawTx, drawnLovelace: drawn.toString() } });
  tab = await findTab(drawTx);

  // 3. Close: a bit later the subscriber ends the tab. Latte gets what has
  // streamed since the draw; the subscriber gets the rest back.
  console.log(`Letting the tab stream for ${WAIT_BEFORE_CLOSE_MS / 60_000} more minutes...`);
  await sleep(WAIT_BEFORE_CLOSE_MS);
  const { closeTx, latteShare, held } = await closeTab(a, builder, script, config, tab);
  saveRecord(network, {
    close: {
      tx: closeTx,
      latteShareLovelace: latteShare.toString(),
      refundedLovelace: (held - latteShare).toString(),
    },
  });

  console.log("");
  console.log("Round trip done:");
  console.log(`  open   ${openTx}  (${ada(PROVE_TOTAL)} locked)`);
  console.log(`  draw   ${drawTx}  (Latte drew ${ada(drawn)})`);
  console.log(`  close  ${closeTx}  (Latte got ${ada(latteShare)}, subscriber got ${ada(held - latteShare)} back)`);
  console.log(`Saved to ${deploymentPath(network)}.`);
}

async function main(): Promise<void> {
  const [command] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "info":
      await info();
      break;
    case "prove":
      await prove();
      break;
    case "close":
      await closeOpenTabs();
      break;
    default:
      throw new Error(`Unknown command "${command}". Use: info | prove | close`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  if (process.env.DEBUG && err instanceof Error) console.error(err.stack, (err as { cause?: unknown }).cause);
  process.exit(1);
});

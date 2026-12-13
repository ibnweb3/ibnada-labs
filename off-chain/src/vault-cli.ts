import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import {
  deserializeAddress,
  ForgeScript,
  MeshWallet,
  mint,
  type NetworkInput,
  output,
  resolveNativeScriptHash,
  stringToHex,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  type Credential,
  type WalletConfig,
} from "@contracts-library/meshjs";

import { findSettingsUtxo, hasBundledBlueprint } from "./contract.js";
import {
  type ChainProvider,
  createProvider,
  type GiftCardEnv,
  loadEnv,
  resolveNetwork,
  topupOnDevnet,
  waitForTx,
} from "./node.js";
import {
  deriveTreasuryWallet,
  depositTreasuryWalletParts,
  launchWalletConfigSettings,
  mintTreasuryWalletParts,
  spendTreasuryWalletParts,
} from "./treasury-wallet.js";
import {
  launchVaultSettings,
  VaultProtocolSettingsClient,
  vaultSettingsRefFor,
} from "./vault-settings.js";
import {
  claimFeesParts,
  composeMultiVaultDepositParts,
  DEFAULT_VAULT_MIN_ADA,
  depositVaultParts,
  harvestVaultParts,
  initVaultParts,
  liquidVaultScript,
  previewDeposit,
  redeemVaultParts,
  sharePriceScaled,
  transferSharesParts,
  vaultDatumFromUtxo,
} from "./vault.js";

// Mesh's HTTP error formatter expects `XMLHttpRequest` in Node error paths.
const g = globalThis as { XMLHttpRequest?: unknown };
g.XMLHttpRequest ??= class {};

const DEPLOYMENTS_DIR = "../deployments";
const ADA = 1_000_000n;
const TREASURY_TOKEN_NAME_HEX = stringToHex("LATTE_TREASURY");
const LP_ASSET_NAME = "MIN_ADA_USDC_LP";
const LP_ASSET_NAME_HEX = stringToHex(LP_ASSET_NAME);

type Accounts = {
  env: GiftCardEnv;
  provider: ChainProvider;
  network: NetworkInput;
  operator: MeshWallet;
  user1: MeshWallet;
  user2: MeshWallet;
  operatorAddress: string;
  user1Address: string;
  user2Address: string;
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
  const provider = createProvider(env.provider);
  const mkWallet = (accountIndex: number) =>
    new MeshWallet({
      networkId: env.networkId,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: env.mnemonic },
      accountIndex,
    });
  const operator = mkWallet(0);
  const user1 = mkWallet(1);
  const user2 = mkWallet(2);
  await Promise.all([operator.init(), user1.init(), user2.init()]);
  return {
    env,
    provider,
    network: await resolveNetwork(env, provider),
    operator,
    user1,
    user2,
    operatorAddress: await operator.getChangeAddress(),
    user1Address: await user1.getChangeAddress(),
    user2Address: await user2.getChangeAddress(),
  };
}

function isPureAda(u: UTxO): boolean {
  return u.output.amount.length === 1 && u.output.amount[0]?.unit === "lovelace";
}

function lovelaceOf(u: UTxO): bigint {
  const found = u.output.amount.find((a) => a.unit === "lovelace");
  return found ? BigInt(found.quantity) : 0n;
}

async function lovelaceAt(provider: ChainProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce((sum, u) => sum + lovelaceOf(u), 0n);
}

const fmtAda = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

function deploymentPath(network: string): string {
  return `${DEPLOYMENTS_DIR}/${network}.json`;
}

function saveRecord(network: string, key: string, record: unknown): void {
  mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  const path = deploymentPath(network);
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};
  writeFileSync(path, `${JSON.stringify({ ...previous, [key]: record }, null, 2)}\n`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function submit(
  a: Accounts,
  label: string,
  build: () => Promise<{ sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }>,
  waitAddress: string,
): Promise<string> {
  let built: Awaited<ReturnType<typeof build>> | undefined;
  for (let attempt = 1; built === undefined; attempt++) {
    try {
      built = await build();
      await built.sign();
    } catch (err) {
      built = undefined;
      if (attempt >= 4) throw err;
      console.log(`  ${label}: build failed (${err instanceof Error ? err.message : err}); retrying...`);
      await sleep(4000 * attempt);
    }
  }
  await built.submit();
  console.log(`  ${label}: submitted ${built.txHash}, waiting...`);
  await waitForTx(a.provider, built.txHash, waitAddress, 600_000);
  if (a.env.provider.kind !== "yaci") {
    await sleep(2500);
  }
  return built.txHash;
}

async function findUtxoWithUnit(
  provider: ChainProvider,
  txHash: string,
  unit: string,
): Promise<UTxO> {
  const utxos = await provider.fetchUTxOs(txHash);
  const found = utxos.find((u) => u.output.amount.some((a) => a.unit === unit));
  if (!found) {
    throw new Error(`No UTxO carrying ${unit} found in ${txHash}.`);
  }
  return found;
}

async function pickPureAdaSeed(provider: ChainProvider, address: string): Promise<UTxO> {
  const utxos = await provider.fetchAddressUTxOs(address);
  const sorted = utxos
    .filter((u) => isPureAda(u) && lovelaceOf(u) >= 3_000_000n)
    .sort((x, y) => Number(lovelaceOf(y) - lovelaceOf(x)));
  if (sorted.length === 0) {
    throw new Error(`No spendable pure-ADA seed UTxO at ${address}.`);
  }
  return sorted[0]!;
}

async function info(): Promise<void> {
  const a = await connect();
  console.log(`Network:              ${a.env.network}`);
  console.log(`Operator (acct 0):    ${a.operatorAddress}`);
  console.log(`  balance:            ${fmtAda(await lovelaceAt(a.provider, a.operatorAddress))}`);
  console.log(`User 1 (acct 1):      ${a.user1Address}`);
  console.log(`  balance:            ${fmtAda(await lovelaceAt(a.provider, a.user1Address))}`);
  console.log(`User 2 (acct 2):      ${a.user2Address}`);
  console.log(`  balance:            ${fmtAda(await lovelaceAt(a.provider, a.user2Address))}`);
}

async function prove(): Promise<void> {
  const a = await connect();
  const network = a.env.provider.kind === "yaci" ? "devnet" : a.env.network;
  const builder = new TxBuilder({ network: a.network, provider: a.provider });
  const operatorCred = keyCredential(a.operatorAddress);
  const { stakeCredentialHash } = deserializeAddress(a.operatorAddress);

  await topupOnDevnet(a.provider, a.operatorAddress, "1000");

  // Ensure Operator has >= 2 pure-ADA UTxOs (for collateral + seeds).
  const opUtxos = await a.provider.fetchAddressUTxOs(a.operatorAddress);
  if (opUtxos.filter(isPureAda).length < 2) {
    await submit(
      a,
      "split operator collateral",
      () =>
        builder.build(
          [output({ address: a.operatorAddress, value: { lovelace: 10n * ADA } })],
          { payer: a.operator },
        ),
      a.operatorAddress,
    );
  }

  // Ensure User 1 has >= 35 ADA and >= 2 pure-ADA UTxOs (10 ADA collateral + 30 ADA spendable).
  const u1Utxos = await a.provider.fetchAddressUTxOs(a.user1Address);
  const u1Bal = u1Utxos.reduce((s, u) => s + lovelaceOf(u), 0n);
  if (u1Bal < 35n * ADA || u1Utxos.filter(isPureAda).length < 2) {
    await submit(
      a,
      "fund user1 (collateral + spendable)",
      () =>
        builder.build(
          [
            output({ address: a.user1Address, value: { lovelace: 10n * ADA } }),
            output({ address: a.user1Address, value: { lovelace: 30n * ADA } }),
          ],
          { payer: a.operator },
        ),
      a.user1Address,
    );
  }

  // Ensure User 2 has a dedicated 10 ADA pure-ADA collateral UTxO before receiving shares.
  const u2Utxos = await a.provider.fetchAddressUTxOs(a.user2Address);
  if (!u2Utxos.some((u) => isPureAda(u) && lovelaceOf(u) >= 5n * ADA)) {
    await submit(
      a,
      "fund user2 collateral",
      () =>
        builder.build(
          [output({ address: a.user2Address, value: { lovelace: 10n * ADA } })],
          { payer: a.operator },
        ),
      a.user2Address,
    );
  }

  // 1. Launch VaultProtocolSettings (10% perf fee, 0.25% exit fee).
  const settingsInit = await launchVaultSettings({
    provider: a.provider,
    network: a.network,
    wallet: a.operator,
    params: {
      paused: false,
      perfFeeBps: 1_000n,
      exitFeeBps: 25n,
      treasury: a.operatorAddress,
    },
    applyDelay: 0,
  });
  const settingsRef = vaultSettingsRefFor(settingsInit.deployment, a.env.networkId);
  const settingsTx = await submit(
    a,
    "launch vault settings",
    async () => settingsInit.built,
    settingsRef.address,
  );
  const settingsClient = new VaultProtocolSettingsClient({
    provider: a.provider,
    network: a.network,
    wallet: a.operator,
    deployment: settingsInit.deployment,
  });
  const settingsUtxo = await findSettingsUtxo(a.provider, settingsClient.ref);
  if (!settingsUtxo) throw new Error("Launched settings UTxO not found.");

  // 2. Launch ContractsLibrary Smart Wallet Treasury (1-of-1 + lovelaceSpendingLimit + feeCap).
  const walletCfg: WalletConfig = {
    members: [operatorCred.hash],
    threshold: 1,
  };
  const walletCfgLaunch = await launchWalletConfigSettings({
    provider: a.provider,
    network: a.network,
    wallet: a.operator,
    config: walletCfg,
    applyDelay: 0,
  });
  await submit(
    a,
    "launch smart-wallet settings",
    async () => walletCfgLaunch.built,
    walletCfgLaunch.ref.address,
  );
  const walletSettingsUtxo = await findSettingsUtxo(a.provider, walletCfgLaunch.ref);
  if (!walletSettingsUtxo) throw new Error("Smart wallet settings UTxO not found.");

  const walletSeed = await pickPureAdaSeed(a.provider, a.operatorAddress);
  const treasury = deriveTreasuryWallet({
    seedUtxo: { txHash: walletSeed.input.txHash, outputIndex: walletSeed.input.outputIndex },
    walletSettingsRef: walletCfgLaunch.ref,
    walletTokenNameHex: TREASURY_TOKEN_NAME_HEX,
    admin: operatorCred,
    maxSpendLovelace: 50_000_000,
    maxFeeLovelace: 3_000_000,
    networkId: a.env.networkId,
  });
  const mintWalletTx = await submit(
    a,
    "mint smart-wallet treasury",
    () =>
      builder.build(
        mintTreasuryWalletParts({
          script: treasury.walletScript,
          walletTokenName: TREASURY_TOKEN_NAME_HEX,
          seedUtxo: walletSeed,
          datum: treasury.initialDatum,
          admin: operatorCred,
          registerScripts: treasury.registerScripts,
          networkId: a.env.networkId,
        }),
        { payer: a.operator },
      ),
    treasury.walletAddress,
  );
  let walletUtxo = await findUtxoWithUnit(
    a.provider,
    mintWalletTx,
    treasury.walletNftUnit,
  );
  const depositWalletTx = await submit(
    a,
    "deposit into smart-wallet treasury",
    () =>
      builder.build(
        depositTreasuryWalletParts({
          script: treasury.walletScript,
          walletUtxo,
          datum: treasury.initialDatum,
          deposit: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
        }),
        { payer: a.operator },
      ),
    treasury.walletAddress,
  );
  walletUtxo = await findUtxoWithUnit(
    a.provider,
    depositWalletTx,
    treasury.walletNftUnit,
  );
  const spendWalletTx = await submit(
    a,
    "spend from smart-wallet treasury (withdraw-0 policies)",
    () =>
      builder.build(
        spendTreasuryWalletParts({
          script: treasury.walletScript,
          walletUtxo,
          settingsUtxo: walletSettingsUtxo,
          datum: treasury.initialDatum,
          payoutAddress: a.operatorAddress,
          payoutAmount: [{ unit: "lovelace", quantity: (2n * ADA).toString() }],
          changeAmount: [
            { unit: "lovelace", quantity: (4_500_000n).toString() },
            { unit: treasury.walletNftUnit, quantity: "1" },
          ],
          signers: [operatorCred.hash],
          spenderScripts: treasury.registerScripts,
        }),
        { payer: a.operator },
      ),
    treasury.walletAddress,
  );

  // 3. Vault #1: ADA Liquid Vault (`lADA`).
  const adaVaultSeed = await pickPureAdaSeed(a.provider, a.operatorAddress);
  const adaVaultScript = liquidVaultScript({
    seedUtxo: { txHash: adaVaultSeed.input.txHash, outputIndex: adaVaultSeed.input.outputIndex },
    settings: settingsClient.ref,
    stakeCredentialHash: stakeCredentialHash || undefined,
    networkId: a.env.networkId,
  });
  const adaInitTx = await submit(
    a,
    "init ADA liquid vault",
    () =>
      builder.build(
        initVaultParts({
          script: adaVaultScript,
          seedUtxo: adaVaultSeed,
          strategist: operatorCred,
          initialLovelace: DEFAULT_VAULT_MIN_ADA,
        }),
        { payer: a.operator },
      ),
    adaVaultScript.address,
  );
  let adaVaultUtxo = await findUtxoWithUnit(a.provider, adaInitTx, adaVaultScript.vaultNftUnit);

  const adaDepositAmount = 20n * ADA;
  let adaDatum = vaultDatumFromUtxo(adaVaultUtxo);
  const adaShares = previewDeposit(
    adaDepositAmount,
    adaDatum.accountedAssets,
    adaDatum.totalShares,
  );
  const adaDepositTx = await submit(
    a,
    "ADA vault: deposit 20 ADA",
    () =>
      builder.build(
        depositVaultParts({
          script: adaVaultScript,
          vaultUtxo: adaVaultUtxo,
          datum: adaDatum,
          settingsUtxo,
          amount: adaDepositAmount,
        }),
        { payer: a.user1 },
      ),
    adaVaultScript.address,
  );
  adaVaultUtxo = await findUtxoWithUnit(a.provider, adaDepositTx, adaVaultScript.vaultNftUnit);
  adaDatum = vaultDatumFromUtxo(adaVaultUtxo);

  const adaTransferQty = adaShares / 2n;
  const adaTransferTx = await submit(
    a,
    "ADA vault: transfer half liquid shares",
    () =>
      builder.build(
        transferSharesParts({
          shareUnit: adaVaultScript.shareUnit,
          quantity: adaTransferQty,
          recipientAddress: a.user2Address,
          minLovelace: 2n * ADA,
        }),
        { payer: a.user1 },
      ),
    a.user2Address,
  );

  const adaHarvestTx = await submit(
    a,
    "ADA vault: harvest +5 ADA yield",
    () =>
      builder.build(
        harvestVaultParts({
          script: adaVaultScript,
          vaultUtxo: adaVaultUtxo,
          datum: adaDatum,
          settingsUtxo,
          perfFeeBps: 1_000n,
          yieldAmount: 5n * ADA,
        }),
        { payer: a.operator },
      ),
    adaVaultScript.address,
  );
  adaVaultUtxo = await findUtxoWithUnit(a.provider, adaHarvestTx, adaVaultScript.vaultNftUnit);
  adaDatum = vaultDatumFromUtxo(adaVaultUtxo);
  const adaPriceAfterHarvest = sharePriceScaled(adaDatum.accountedAssets, adaDatum.totalShares);

  const adaRedeemTx = await submit(
    a,
    "ADA vault: user2 redeem liquid shares",
    () =>
      builder.build(
        redeemVaultParts({
          script: adaVaultScript,
          vaultUtxo: adaVaultUtxo,
          datum: adaDatum,
          settingsUtxo,
          exitFeeBps: 25n,
          shares: adaTransferQty,
        }),
        { payer: a.user2 },
      ),
    adaVaultScript.address,
  );
  adaVaultUtxo = await findUtxoWithUnit(a.provider, adaRedeemTx, adaVaultScript.vaultNftUnit);
  adaDatum = vaultDatumFromUtxo(adaVaultUtxo);

  const adaClaimFeesTx = await submit(
    a,
    "ADA vault: claim accrued fees",
    () =>
      builder.build(
        claimFeesParts({
          script: adaVaultScript,
          vaultUtxo: adaVaultUtxo,
          datum: adaDatum,
          settingsUtxo,
          treasuryAddress: a.operatorAddress,
        }),
        { payer: a.operator },
      ),
    adaVaultScript.address,
  );

  // 4. Vault #2: Native LP Token Liquid Vault (`lLP`).
  const lpForgeScript = ForgeScript.withOneSignature(a.operatorAddress);
  const lpPolicyId = resolveNativeScriptHash({ type: "sig", keyHash: operatorCred.hash });
  const lpUnit = lpPolicyId + LP_ASSET_NAME_HEX;
  const mintLpTx = await submit(
    a,
    "mint demo MIN_ADA_USDC_LP tokens",
    () =>
      builder.build(
        [
          mint.native({
            script: lpForgeScript,
            assets: { [LP_ASSET_NAME_HEX]: 10_000n },
          }),
          output({
            address: a.operatorAddress,
            value: { lovelace: 2n * ADA, [lpUnit]: 9_000n },
          }),
          output({
            address: a.user1Address,
            value: { lovelace: 2n * ADA, [lpUnit]: 1_000n },
          }),
        ],
        { payer: a.operator },
      ),
    a.user1Address,
  );

  const lpVaultSeed = await pickPureAdaSeed(a.provider, a.operatorAddress);
  const lpVaultScript = liquidVaultScript({
    seedUtxo: { txHash: lpVaultSeed.input.txHash, outputIndex: lpVaultSeed.input.outputIndex },
    settings: settingsClient.ref,
    stakeCredentialHash: stakeCredentialHash || undefined,
    networkId: a.env.networkId,
  });
  const lpInitTx = await submit(
    a,
    "init LP liquid vault",
    () =>
      builder.build(
        initVaultParts({
          script: lpVaultScript,
          seedUtxo: lpVaultSeed,
          underlyingPolicy: lpPolicyId,
          underlyingAsset: LP_ASSET_NAME_HEX,
          strategist: operatorCred,
          initialLovelace: DEFAULT_VAULT_MIN_ADA,
        }),
        { payer: a.operator },
      ),
    lpVaultScript.address,
  );
  let lpVaultUtxo = await findUtxoWithUnit(a.provider, lpInitTx, lpVaultScript.vaultNftUnit);
  let lpDatum = vaultDatumFromUtxo(lpVaultUtxo);

  const lpDepositAmt = 1_000n;
  const lpShares = previewDeposit(lpDepositAmt, lpDatum.accountedAssets, lpDatum.totalShares);
  const lpDepositTx = await submit(
    a,
    "LP vault: deposit 1000 LP",
    () =>
      builder.build(
        depositVaultParts({
          script: lpVaultScript,
          vaultUtxo: lpVaultUtxo,
          datum: lpDatum,
          settingsUtxo,
          amount: lpDepositAmt,
        }),
        { payer: a.user1 },
      ),
    lpVaultScript.address,
  );
  lpVaultUtxo = await findUtxoWithUnit(a.provider, lpDepositTx, lpVaultScript.vaultNftUnit);
  lpDatum = vaultDatumFromUtxo(lpVaultUtxo);

  const lpHarvestTx = await submit(
    a,
    "LP vault: harvest +100 LP yield",
    () =>
      builder.build(
        harvestVaultParts({
          script: lpVaultScript,
          vaultUtxo: lpVaultUtxo,
          datum: lpDatum,
          settingsUtxo,
          perfFeeBps: 1_000n,
          yieldAmount: 100n,
        }),
        { payer: a.operator },
      ),
    lpVaultScript.address,
  );
  lpVaultUtxo = await findUtxoWithUnit(a.provider, lpHarvestTx, lpVaultScript.vaultNftUnit);
  lpDatum = vaultDatumFromUtxo(lpVaultUtxo);
  const lpPriceAfterHarvest = sharePriceScaled(lpDatum.accountedAssets, lpDatum.totalShares);

  const lpRedeemTx = await submit(
    a,
    "LP vault: user1 redeem half LP shares",
    () =>
      builder.build(
        redeemVaultParts({
          script: lpVaultScript,
          vaultUtxo: lpVaultUtxo,
          datum: lpDatum,
          settingsUtxo,
          exitFeeBps: 25n,
          shares: lpShares / 2n,
        }),
        { payer: a.user1 },
      ),
    lpVaultScript.address,
  );
  lpVaultUtxo = await findUtxoWithUnit(a.provider, lpRedeemTx, lpVaultScript.vaultNftUnit);
  lpDatum = vaultDatumFromUtxo(lpVaultUtxo);

  const lpClaimFeesTx = await submit(
    a,
    "LP vault: claim accrued LP fees",
    () =>
      builder.build(
        claimFeesParts({
          script: lpVaultScript,
          vaultUtxo: lpVaultUtxo,
          datum: lpDatum,
          settingsUtxo,
          treasuryAddress: a.operatorAddress,
        }),
        { payer: a.operator },
      ),
    lpVaultScript.address,
  );

  saveRecord(network, "liquidVault", {
    deployedAt: new Date().toISOString(),
    validator: "liquid_vault.liquid_vault.spend",
    settings: {
      ...settingsClient.ref,
      deployment: settingsInit.deployment,
      tx: settingsTx,
    },
    smartWalletTreasury: {
      policyId: treasury.walletPolicyId,
      address: treasury.walletAddress,
      nftUnit: treasury.walletNftUnit,
      settingsRef: walletCfgLaunch.ref,
      mintTx: mintWalletTx,
      depositTx: depositWalletTx,
      spendTx: spendWalletTx,
    },
    adaVault: {
      policyId: adaVaultScript.policyId,
      scriptAddress: adaVaultScript.address,
      vaultNftUnit: adaVaultScript.vaultNftUnit,
      shareUnit: adaVaultScript.shareUnit,
      seedUtxo: { txHash: adaVaultSeed.input.txHash, outputIndex: adaVaultSeed.input.outputIndex },
      transactions: {
        initTx: adaInitTx,
        depositTx: adaDepositTx,
        transferTx: adaTransferTx,
        harvestTx: adaHarvestTx,
        redeemTx: adaRedeemTx,
        claimFeesTx: adaClaimFeesTx,
      },
      sharePriceAfterHarvestScaled: adaPriceAfterHarvest.toString(),
    },
    lpVault: {
      policyId: lpVaultScript.policyId,
      scriptAddress: lpVaultScript.address,
      vaultNftUnit: lpVaultScript.vaultNftUnit,
      shareUnit: lpVaultScript.shareUnit,
      underlyingPolicy: lpPolicyId,
      underlyingAsset: LP_ASSET_NAME_HEX,
      underlyingName: LP_ASSET_NAME,
      seedUtxo: { txHash: lpVaultSeed.input.txHash, outputIndex: lpVaultSeed.input.outputIndex },
      transactions: {
        mintLpTx,
        initTx: lpInitTx,
        depositTx: lpDepositTx,
        harvestTx: lpHarvestTx,
        redeemTx: lpRedeemTx,
        claimFeesTx: lpClaimFeesTx,
      },
      sharePriceAfterHarvestScaled: lpPriceAfterHarvest.toString(),
    },
  });

  console.log("");
  console.log("Liquid Vault full round trip complete:");
  console.log(`  Settings policyId:  ${settingsClient.ref.policyId}`);
  console.log(`  SmartWallet addr:   ${treasury.walletAddress}`);
  console.log(`  ADA Vault policyId: ${adaVaultScript.policyId}`);
  console.log(`  ADA Vault address:  ${adaVaultScript.address}`);
  console.log(`  LP Vault policyId:  ${lpVaultScript.policyId}`);
  console.log(`  LP Vault address:   ${lpVaultScript.address}`);
  console.log(`  Saved to ${deploymentPath(network)}.`);
}

type SavedLiquidVaultDeployment = {
  liquidVault?: {
    settings: {
      policyId: string;
      tokenName: string;
      address: string;
    };
    adaVault: {
      policyId: string;
      scriptAddress: string;
      vaultNftUnit: string;
      shareUnit: string;
      seedUtxo: { txHash: string; outputIndex: number };
    };
    lpVault: {
      policyId: string;
      scriptAddress: string;
      vaultNftUnit: string;
      shareUnit: string;
      seedUtxo: { txHash: string; outputIndex: number };
    };
  };
};

async function compose(): Promise<void> {
  const a = await connect();
  const network = a.env.provider.kind === "yaci" ? "devnet" : a.env.network;
  const path = deploymentPath(network);
  if (!existsSync(path)) {
    throw new Error(`No deployment file at ${path}. Run \`vault-prove\` first.`);
  }
  const saved = JSON.parse(readFileSync(path, "utf-8")) as SavedLiquidVaultDeployment;
  const lv = saved.liquidVault;
  if (!lv) {
    throw new Error(`No \`liquidVault\` deployment found in ${path}.`);
  }

  const builder = new TxBuilder({ network: a.network, provider: a.provider });
  const operatorCred = keyCredential(a.operatorAddress);
  const { stakeCredentialHash } = deserializeAddress(a.operatorAddress);

  const adaVaultScript = liquidVaultScript({
    seedUtxo: lv.adaVault.seedUtxo,
    settings: lv.settings,
    stakeCredentialHash: stakeCredentialHash || undefined,
    networkId: a.env.networkId,
  });
  const lpVaultScript = liquidVaultScript({
    seedUtxo: lv.lpVault.seedUtxo,
    settings: lv.settings,
    stakeCredentialHash: stakeCredentialHash || undefined,
    networkId: a.env.networkId,
  });
  if (adaVaultScript.policyId !== lv.adaVault.policyId) {
    throw new Error(
      `Derived ADA vault policy (${adaVaultScript.policyId}) does not match saved deployment (${lv.adaVault.policyId}).`,
    );
  }
  if (lpVaultScript.policyId !== lv.lpVault.policyId) {
    throw new Error(
      `Derived LP vault policy (${lpVaultScript.policyId}) does not match saved deployment (${lv.lpVault.policyId}).`,
    );
  }

  const settingsUtxo = await findSettingsUtxo(a.provider, lv.settings);
  if (!settingsUtxo) throw new Error(`Settings UTxO not found at ${lv.settings.address}.`);

  const adaUtxos = await a.provider.fetchAddressUTxOs(
    adaVaultScript.address,
    adaVaultScript.vaultNftUnit,
  );
  const adaVaultUtxo = adaUtxos.find((u) => u.output.plutusData !== undefined);
  if (!adaVaultUtxo) throw new Error(`Live lADA vault UTxO not found at ${adaVaultScript.address}.`);
  const adaDatum = vaultDatumFromUtxo(adaVaultUtxo);

  const lpUtxos = await a.provider.fetchAddressUTxOs(
    lpVaultScript.address,
    lpVaultScript.vaultNftUnit,
  );
  const lpVaultUtxo = lpUtxos.find((u) => u.output.plutusData !== undefined);
  if (!lpVaultUtxo) throw new Error(`Live lLP vault UTxO not found at ${lpVaultScript.address}.`);
  const lpDatum = vaultDatumFromUtxo(lpVaultUtxo);

  const zapForgeScript = ForgeScript.withOneSignature(a.operatorAddress);
  const foreignPolicyId = resolveNativeScriptHash({ type: "sig", keyHash: operatorCred.hash });
  const zapReceiptNameHex = stringToHex("LATTE_ZAP_RECEIPT");
  const foreignReceiptUnit = foreignPolicyId + zapReceiptNameHex;

  const adaDepositAmount = 2_000_000n;
  const lpDepositAmount = 50n;

  const { parts, sharesOutByLabel } = composeMultiVaultDepositParts({
    vaults: [
      {
        script: adaVaultScript,
        vaultUtxo: adaVaultUtxo,
        datum: adaDatum,
        amount: adaDepositAmount,
        label: "ada",
      },
      {
        script: lpVaultScript,
        vaultUtxo: lpVaultUtxo,
        datum: lpDatum,
        amount: lpDepositAmount,
        label: "lp",
      },
    ],
    settingsUtxo,
    shareRecipient: {
      address: a.user2Address,
      minLovelace: 2_500_000n,
      extraAssets: { [foreignReceiptUnit]: 1n },
    },
  });

  const composeTx = await submit(
    a,
    "atomic multi-protocol zap (lADA + lLP + foreign receipt mint)",
    () =>
      builder.build(
        [
          ...parts,
          mint.native({
            script: zapForgeScript,
            assets: { [zapReceiptNameHex]: 1n },
          }),
        ],
        { payer: a.operator },
      ),
    adaVaultScript.address,
  );

  saveRecord(network, "liquidVault", {
    ...lv,
    composableZap: {
      tx: composeTx,
      executedAt: new Date().toISOString(),
      adaDepositLovelace: adaDepositAmount.toString(),
      adaSharesMinted: sharesOutByLabel.ada!.toString(),
      lpDepositAmount: lpDepositAmount.toString(),
      lpSharesMinted: sharesOutByLabel.lp!.toString(),
      foreignReceiptPolicyId: foreignPolicyId,
      foreignReceiptUnit,
      recipient: a.user2Address,
    },
  });

  console.log("");
  console.log("Atomic composable multi-vault zap complete:");
  console.log(`  Tx:            ${composeTx}`);
  console.log(`  lADA minted:   ${sharesOutByLabel.ada!.toString()}`);
  console.log(`  lLP minted:    ${sharesOutByLabel.lp!.toString()}`);
  console.log(`  Zap receipt:   ${foreignReceiptUnit}`);
  console.log(`  Recipient:     ${a.user2Address}`);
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
    case "compose":
      await compose();
      break;
    default:
      throw new Error(`Unknown command "${command}". Use: info | prove | compose`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  if (process.env.DEBUG && err instanceof Error) console.error(err.stack);
  process.exit(1);
});

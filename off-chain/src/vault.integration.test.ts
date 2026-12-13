import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  ForgeScript,
  MeshWallet,
  mint,
  output,
  resolveNativeScriptHash,
  stringToHex,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { type Credential, type WalletConfig } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { findSettingsUtxo, hasBundledBlueprint } from "./shared.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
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
  type VaultSettingsParams,
} from "./vault-settings.js";
import {
  claimFeesParts,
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

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("LiquidVault + Settings + SmartWallet on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signAndSubmit(
  provider: YaciProvider,
  built: BuiltTx,
  waitAddress?: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, waitAddress);
  return built.txHash;
}

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function findUtxoWithUnit(
  provider: YaciProvider,
  txHash: string,
  unit: string,
): Promise<UTxO> {
  const utxos = await provider.fetchUTxOs(txHash);
  const found = utxos.find((u) => u.output.amount.some((a) => a.unit === unit));
  if (!found) throw new Error(`No UTxO carrying ${unit} in ${txHash}`);
  return found;
}

function keyCredential(address: string): Credential {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key hash`);
  return { kind: "key", hash: pubKeyHash };
}

(canRun ? describe : describe.skip)(
  "LiquidVault + Settings + SmartWallet on a Yaci devnet",
  () => {
    it("runs ADA and LP vault lifecycles, SmartWallet treasury spend, and pause-safe redeems", async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const mkWallet = async () => {
        const brewed = MeshWallet.brew();
        const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
        const w = new MeshWallet({
          networkId: 0,
          fetcher: provider,
          submitter: provider,
          key: { type: "mnemonic", words },
        });
        await w.init();
        return { wallet: w, words, address: await w.getChangeAddress() };
      };

      const op = await mkWallet();
      const u1 = await mkWallet();
      const u2 = await mkWallet();

      // Yaci's faucet spends one UTxO per top-up, so parallel top-ups race for
      // it ("All inputs are spent"). Fund one at a time, retrying briefly.
      const topups: Array<[string, string]> = [
        [op.address, "10"],
        [op.address, "1000"],
        [op.address, "1000"],
        [u1.address, "10"],
        [u1.address, "100"],
        [u2.address, "10"],
        [u2.address, "20"],
      ];
      for (const [address, ada] of topups) {
        for (let attempt = 1; ; attempt++) {
          try {
            await provider.addressTopup(address, ada);
            break;
          } catch (err) {
            if (attempt >= 5) throw err;
            await new Promise((r) => setTimeout(r, 3000));
          }
        }
      }
      await Promise.all([
        poll(() => provider.fetchAddressUTxOs(op.address), (xs) => xs.length >= 3),
        poll(() => provider.fetchAddressUTxOs(u1.address), (xs) => xs.length >= 2),
        poll(() => provider.fetchAddressUTxOs(u2.address), (xs) => xs.length >= 2),
      ]);

      const network = await resolveNetwork(
        {
          network: "preview",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: op.words,
        },
        provider,
      );
      const builder = new TxBuilder({ network, provider });
      const opCred = keyCredential(op.address);

      // 1. Launch VaultProtocolSettings.
      const baseParams: VaultSettingsParams = {
        paused: false,
        perfFeeBps: 1_000n,
        exitFeeBps: 25n,
        treasury: op.address,
      };
      const settingsLaunch = await launchVaultSettings({
        provider,
        network,
        wallet: op.wallet,
        params: baseParams,
        applyDelay: 0,
      });
      const settingsClient = new VaultProtocolSettingsClient({
        provider,
        network,
        wallet: op.wallet,
        deployment: settingsLaunch.deployment,
      });
      await signAndSubmit(provider, settingsLaunch.built, settingsClient.ref.address);
      let settingsUtxo = await findSettingsUtxo(provider, settingsClient.ref);
      expect(settingsUtxo).toBeDefined();

      const setPaused = async (paused: boolean) => {
        const proposal = await settingsClient.propose({ ...baseParams, paused });
        await signAndSubmit(provider, proposal.built, settingsClient.ref.address);
        await waitUntil(provider, proposal.applyAfter);
        await signAndSubmit(
          provider,
          await settingsClient.apply(),
          settingsClient.ref.address,
        );
        const found = await findSettingsUtxo(provider, settingsClient.ref);
        expect(found).toBeDefined();
        settingsUtxo = found!;
      };

      // 2. Smart Wallet treasury: mint -> deposit -> spend (withdraw-0 policies).
      const walletCfg: WalletConfig = { members: [opCred.hash], threshold: 1 };
      const walletCfgLaunch = await launchWalletConfigSettings({
        provider,
        network,
        wallet: op.wallet,
        config: walletCfg,
        applyDelay: 0,
      });
      await signAndSubmit(provider, walletCfgLaunch.built, walletCfgLaunch.ref.address);
      const walletSettingsUtxo = await findSettingsUtxo(provider, walletCfgLaunch.ref);
      expect(walletSettingsUtxo).toBeDefined();

      const opUtxos = await provider.fetchAddressUTxOs(op.address);
      const walletSeed = opUtxos[0]!;
      const tokenHex = stringToHex("LATTE_TREASURY");
      const treasury = deriveTreasuryWallet({
        seedUtxo: walletSeed.input,
        walletSettingsRef: walletCfgLaunch.ref,
        walletTokenNameHex: tokenHex,
        admin: opCred,
        maxSpendLovelace: 50_000_000,
        maxFeeLovelace: 3_000_000,
        networkId: 0,
      });
      const mintWalletTx = await signAndSubmit(
        provider,
        await builder.build(
          mintTreasuryWalletParts({
            script: treasury.walletScript,
            walletTokenName: tokenHex,
            seedUtxo: walletSeed,
            datum: treasury.initialDatum,
            admin: opCred,
            registerScripts: treasury.registerScripts,
            networkId: 0,
          }),
          { payer: op.wallet },
        ),
        treasury.walletAddress,
      );
      let walletUtxo = await findUtxoWithUnit(
        provider,
        mintWalletTx,
        treasury.walletNftUnit,
      );
      const depositWalletTx = await signAndSubmit(
        provider,
        await builder.build(
          depositTreasuryWalletParts({
            script: treasury.walletScript,
            walletUtxo,
            datum: treasury.initialDatum,
            deposit: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
          }),
          { payer: op.wallet },
        ),
        treasury.walletAddress,
      );
      walletUtxo = await findUtxoWithUnit(
        provider,
        depositWalletTx,
        treasury.walletNftUnit,
      );
      const spendWalletTx = await signAndSubmit(
        provider,
        await builder.build(
          spendTreasuryWalletParts({
            script: treasury.walletScript,
            walletUtxo,
            settingsUtxo: walletSettingsUtxo!,
            datum: treasury.initialDatum,
            payoutAddress: op.address,
            payoutAmount: [{ unit: "lovelace", quantity: (2n * ADA).toString() }],
            changeAmount: [
              { unit: "lovelace", quantity: (4_500_000n).toString() },
              { unit: treasury.walletNftUnit, quantity: "1" },
            ],
            signers: [opCred.hash],
            spenderScripts: treasury.registerScripts,
          }),
          { payer: op.wallet },
        ),
        treasury.walletAddress,
      );
      expect(spendWalletTx).toMatch(/^[0-9a-f]{64}$/);

      // 3. ADA Liquid Vault: Init -> Deposit -> Transfer -> Harvest -> Pause -> Redeem -> ClaimFees.
      const adaSeed = (await provider.fetchAddressUTxOs(op.address)).find(
        (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0]!.quantity) > 5n * ADA,
      )!;
      const adaScript = liquidVaultScript({
        seedUtxo: adaSeed.input,
        settings: settingsClient.ref,
        networkId: 0,
      });
      const adaInitTx = await signAndSubmit(
        provider,
        await builder.build(
          initVaultParts({
            script: adaScript,
            seedUtxo: adaSeed,
            strategist: opCred,
            initialLovelace: DEFAULT_VAULT_MIN_ADA,
          }),
          { payer: op.wallet },
        ),
        adaScript.address,
      );
      let adaUtxo = await findUtxoWithUnit(provider, adaInitTx, adaScript.vaultNftUnit);
      let adaDatum = vaultDatumFromUtxo(adaUtxo);

      const depositAmt = 20n * ADA;
      const expectedShares = previewDeposit(
        depositAmt,
        adaDatum.accountedAssets,
        adaDatum.totalShares,
      );
      const adaDepositTx = await signAndSubmit(
        provider,
        await builder.build(
          depositVaultParts({
            script: adaScript,
            vaultUtxo: adaUtxo,
            datum: adaDatum,
            settingsUtxo: settingsUtxo!,
            amount: depositAmt,
          }),
          { payer: u1.wallet },
        ),
        adaScript.address,
      );
      adaUtxo = await findUtxoWithUnit(provider, adaDepositTx, adaScript.vaultNftUnit);
      adaDatum = vaultDatumFromUtxo(adaUtxo);

      const halfShares = expectedShares / 2n;
      await signAndSubmit(
        provider,
        await builder.build(
          transferSharesParts({
            shareUnit: adaScript.shareUnit,
            quantity: halfShares,
            recipientAddress: u2.address,
            minLovelace: 2n * ADA,
          }),
          { payer: u1.wallet },
        ),
        u2.address,
      );

      const adaHarvestTx = await signAndSubmit(
        provider,
        await builder.build(
          harvestVaultParts({
            script: adaScript,
            vaultUtxo: adaUtxo,
            datum: adaDatum,
            settingsUtxo: settingsUtxo!,
            perfFeeBps: 1_000n,
            yieldAmount: 5n * ADA,
          }),
          { payer: op.wallet },
        ),
        adaScript.address,
      );
      adaUtxo = await findUtxoWithUnit(provider, adaHarvestTx, adaScript.vaultNftUnit);
      adaDatum = vaultDatumFromUtxo(adaUtxo);
      expect(adaDatum.accruedFees).toBe(500_000n);
      expect(sharePriceScaled(adaDatum.accountedAssets, adaDatum.totalShares)).toBeGreaterThan(
        1_000_000n,
      );

      // Pause protocol: Deposit fails, Redeem still succeeds.
      await setPaused(true);
      await expect(
        builder.build(
          depositVaultParts({
            script: adaScript,
            vaultUtxo: adaUtxo,
            datum: adaDatum,
            settingsUtxo: settingsUtxo!,
            amount: 5n * ADA,
          }),
          { payer: u1.wallet },
        ),
      ).rejects.toThrow();

      const adaRedeemTx = await signAndSubmit(
        provider,
        await builder.build(
          redeemVaultParts({
            script: adaScript,
            vaultUtxo: adaUtxo,
            datum: adaDatum,
            settingsUtxo: settingsUtxo!,
            exitFeeBps: 25n,
            shares: halfShares,
          }),
          { payer: u2.wallet },
        ),
        adaScript.address,
      );
      adaUtxo = await findUtxoWithUnit(provider, adaRedeemTx, adaScript.vaultNftUnit);
      adaDatum = vaultDatumFromUtxo(adaUtxo);

      await setPaused(false);
      const adaClaimTx = await signAndSubmit(
        provider,
        await builder.build(
          claimFeesParts({
            script: adaScript,
            vaultUtxo: adaUtxo,
            datum: adaDatum,
            settingsUtxo: settingsUtxo!,
            treasuryAddress: op.address,
          }),
          { payer: op.wallet },
        ),
        adaScript.address,
      );
      adaUtxo = await findUtxoWithUnit(provider, adaClaimTx, adaScript.vaultNftUnit);
      expect(vaultDatumFromUtxo(adaUtxo).accruedFees).toBe(0n);

      // 4. Native LP Token Liquid Vault lifecycle.
      const lpNameHex = stringToHex("MIN_ADA_USDC_LP");
      const lpForge = ForgeScript.withOneSignature(op.address);
      const lpPolicy = resolveNativeScriptHash({ type: "sig", keyHash: opCred.hash });
      const lpUnit = lpPolicy + lpNameHex;
      await signAndSubmit(
        provider,
        await builder.build(
          [
            mint.native({ script: lpForge, assets: { [lpNameHex]: 10_000n } }),
            output({ address: op.address, value: { lovelace: 2n * ADA, [lpUnit]: 9_000n } }),
            output({ address: u1.address, value: { lovelace: 2n * ADA, [lpUnit]: 1_000n } }),
          ],
          { payer: op.wallet },
        ),
        u1.address,
      );

      const lpSeed = (await provider.fetchAddressUTxOs(op.address)).find(
        (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0]!.quantity) > 5n * ADA,
      )!;
      const lpScript = liquidVaultScript({
        seedUtxo: lpSeed.input,
        settings: settingsClient.ref,
        networkId: 0,
      });
      const lpInitTx = await signAndSubmit(
        provider,
        await builder.build(
          initVaultParts({
            script: lpScript,
            seedUtxo: lpSeed,
            underlyingPolicy: lpPolicy,
            underlyingAsset: lpNameHex,
            strategist: opCred,
          }),
          { payer: op.wallet },
        ),
        lpScript.address,
      );
      let lpUtxo = await findUtxoWithUnit(provider, lpInitTx, lpScript.vaultNftUnit);
      let lpDatum = vaultDatumFromUtxo(lpUtxo);

      const lpShares = previewDeposit(1_000n, lpDatum.accountedAssets, lpDatum.totalShares);
      const lpDepTx = await signAndSubmit(
        provider,
        await builder.build(
          depositVaultParts({
            script: lpScript,
            vaultUtxo: lpUtxo,
            datum: lpDatum,
            settingsUtxo: settingsUtxo!,
            amount: 1_000n,
          }),
          { payer: u1.wallet },
        ),
        lpScript.address,
      );
      lpUtxo = await findUtxoWithUnit(provider, lpDepTx, lpScript.vaultNftUnit);
      lpDatum = vaultDatumFromUtxo(lpUtxo);

      const lpHarvTx = await signAndSubmit(
        provider,
        await builder.build(
          harvestVaultParts({
            script: lpScript,
            vaultUtxo: lpUtxo,
            datum: lpDatum,
            settingsUtxo: settingsUtxo!,
            perfFeeBps: 1_000n,
            yieldAmount: 100n,
          }),
          { payer: op.wallet },
        ),
        lpScript.address,
      );
      lpUtxo = await findUtxoWithUnit(provider, lpHarvTx, lpScript.vaultNftUnit);
      lpDatum = vaultDatumFromUtxo(lpUtxo);

      const lpRedTx = await signAndSubmit(
        provider,
        await builder.build(
          redeemVaultParts({
            script: lpScript,
            vaultUtxo: lpUtxo,
            datum: lpDatum,
            settingsUtxo: settingsUtxo!,
            exitFeeBps: 25n,
            shares: lpShares / 2n,
          }),
          { payer: u1.wallet },
        ),
        lpScript.address,
      );
      lpUtxo = await findUtxoWithUnit(provider, lpRedTx, lpScript.vaultNftUnit);
      lpDatum = vaultDatumFromUtxo(lpUtxo);

      const lpClaimTx = await signAndSubmit(
        provider,
        await builder.build(
          claimFeesParts({
            script: lpScript,
            vaultUtxo: lpUtxo,
            datum: lpDatum,
            settingsUtxo: settingsUtxo!,
            treasuryAddress: op.address,
          }),
          { payer: op.wallet },
        ),
        lpScript.address,
      );
      lpUtxo = await findUtxoWithUnit(provider, lpClaimTx, lpScript.vaultNftUnit);
      expect(vaultDatumFromUtxo(lpUtxo).accruedFees).toBe(0n);
    }, 600_000);
  },
);

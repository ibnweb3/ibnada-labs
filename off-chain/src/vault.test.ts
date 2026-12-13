import { mConStr0, serializeData, stringToHex, type UTxO } from "@meshsdk/core";
import { settingsDatumToData, type Credential } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  deriveTreasuryWallet,
  walletConfigSettingsRefFor,
} from "./treasury-wallet.js";
import {
  decodeVaultSettings,
  MAX_EXIT_FEE_BPS,
  MAX_PERF_FEE_BPS,
  vaultProtocolSettingsData,
  vaultSettingsRefFor,
} from "./vault-settings.js";
import {
  ceilBps,
  claimFeesParts,
  composeMultiVaultDepositParts,
  DEFAULT_VAULT_MIN_ADA,
  depositVaultParts,
  harvestVaultParts,
  initVaultParts,
  liquidVaultScript,
  previewDeposit,
  previewRedeem,
  redeemVaultParts,
  SHARE_TOKEN_NAME_HEX,
  sharePriceScaled,
  transferSharesParts,
  VAULT_NFT_NAME_HEX,
  vaultDatumFromUtxo,
  vaultDatumToData,
  type VaultDatum,
} from "./vault.js";

const bundled = hasBundledBlueprint();

const SEED_UTXO = {
  txHash: "11".repeat(32),
  outputIndex: 0,
};

const STRATEGIST_KEY: Credential = {
  kind: "key",
  hash: "0a".repeat(28),
};

const STRATEGIST_SCRIPT: Credential = {
  kind: "script",
  hash: "0b".repeat(28),
};

const TREASURY_ADDRESS =
  "addr_test1vq9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2lvzys";

const STAKE_KEY_HASH = "5f".repeat(28);

const SETTINGS_DEPLOYMENT = {
  seedUtxo: SEED_UTXO,
  authKeyHash: "0a".repeat(28),
  applyDelay: 0,
};

const SOME_SETTINGS_UTXO: UTxO = {
  input: { txHash: "99".repeat(32), outputIndex: 0 },
  output: {
    address: "addr_test1wpa857n60fa857n60fa857n60fa857n60fa857n60fa857sd2gdtd",
    amount: [{ unit: "lovelace", quantity: "2000000" }],
  },
};

function makeSeedUtxo(): UTxO {
  return {
    input: SEED_UTXO,
    output: {
      address: TREASURY_ADDRESS,
      amount: [{ unit: "lovelace", quantity: "5000000" }],
    },
  };
}

function makeVaultUtxo(
  address: string,
  nftUnit: string,
  datum: VaultDatum,
  lovelace: bigint,
  extraAssets: Record<string, bigint> = {},
): UTxO {
  const amount = [
    { unit: "lovelace", quantity: lovelace.toString() },
    { unit: nftUnit, quantity: "1" },
    ...Object.entries(extraAssets).map(([unit, qty]) => ({
      unit,
      quantity: qty.toString(),
    })),
  ];
  return {
    input: { txHash: "22".repeat(32), outputIndex: 1 },
    output: {
      address,
      amount,
      plutusData: serializeData(vaultDatumToData(datum), "Mesh"),
    },
  };
}

describe("liquid vault math (mirrors liquid_vault.ak)", () => {
  it("computes ceilBps consistently with Aiken", () => {
    expect(ceilBps(10_000_000n, 1_000n)).toBe(1_000_000n);
    expect(ceilBps(1n, 25n)).toBe(1n);
    expect(ceilBps(0n, 25n)).toBe(0n);
    expect(ceilBps(10_000_000n, 0n)).toBe(0n);
  });

  it("matches virtual-offset deposit and redeem math", () => {
    const shares = previewDeposit(10_000_000n, 0n, 0n);
    expect(shares).toBe(10_000_000_000n);
    expect(previewRedeem(shares, 10_000_000n, shares)).toBe(10_000_000n);

    // After +9 ADA net yield on 100 ADA vault: 109 ADA / 100k shares = 1.09 ADA
    expect(sharePriceScaled(109_000_000n, 100_000_000_000n)).toBe(1_089_999n);
  });

  it("blocks first-depositor donation inflation and rounding drain", () => {
    // Attacker deposits 1 lovelace -> 1000 shares. Even if 10,000 ADA is donated
    // externally to the UTxO, accountedAssets stays 1n so victim gets full shares.
    const victimShares = previewDeposit(5_000_000n, 1n, 1_000n);
    expect(victimShares).toBe(5_000_000_000n);

    for (const amt of [1n, 7n, 13n, 99n, 1_000n, 999_999n, 5_000_000n]) {
      const s = previewDeposit(amt, 123_456n, 789_012n);
      const back = previewRedeem(s, 123_456n + amt, 789_012n + s);
      expect(back).toBeLessThanOrEqual(amt);
    }
  });
});

describe("VaultProtocolSettings off-chain", () => {
  it("derives settings ref and round-trips paused/unpaused + fees + treasury", () => {
    const ref = vaultSettingsRefFor(SETTINGS_DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.address.startsWith("addr_test1")).toBe(true);

    const current = {
      paused: false,
      perfFeeBps: 1_000n,
      exitFeeBps: 25n,
      treasury: TREASURY_ADDRESS,
    };
    const next = {
      paused: true,
      perfFeeBps: 1_500n,
      exitFeeBps: 50n,
      treasury: TREASURY_ADDRESS,
    };
    const cbor = serializeData(
      settingsDatumToData({
        current: vaultProtocolSettingsData(current),
        next: vaultProtocolSettingsData(next),
        nextApply: 1_700_000_000_000,
      }),
      "Mesh",
    );
    expect(decodeVaultSettings(cbor, 0).state).toEqual({
      current,
      pending: { params: next, applyAfter: 1_700_000_000_000 },
    });
  });

  it("rejects out-of-bounds fee parameters", () => {
    expect(() =>
      vaultProtocolSettingsData({
        paused: false,
        perfFeeBps: MAX_PERF_FEE_BPS + 1n,
        exitFeeBps: 0n,
        treasury: TREASURY_ADDRESS,
      }),
    ).toThrow(/perfFeeBps/);
    expect(() =>
      vaultProtocolSettingsData({
        paused: false,
        perfFeeBps: 0n,
        exitFeeBps: MAX_EXIT_FEE_BPS + 1n,
        treasury: TREASURY_ADDRESS,
      }),
    ).toThrow(/exitFeeBps/);
    expect(() =>
      decodeVaultSettings(
        serializeData(
          settingsDatumToData({
            current: mConStr0([5]),
            next: null,
            nextApply: null,
          }),
          "Mesh",
        ),
      ),
    ).toThrow(/VaultSettingsParams|VaultProtocolSettings/);
  });
});

describe("VaultDatum encoding", () => {
  it("round-trips ADA vault (key strategist) and LP vault (script strategist)", () => {
    const adaDatum: VaultDatum = {
      underlyingPolicy: "",
      underlyingAsset: "",
      accountedAssets: 100_000_000n,
      totalShares: 100_000_000_000n,
      accruedFees: 1_000_000n,
      strategist: STRATEGIST_KEY,
      totalYieldHarvested: 10_000_000n,
      totalFeesPaid: 500_000n,
    };
    const lpDatum: VaultDatum = {
      ...adaDatum,
      underlyingPolicy: "22".repeat(28),
      underlyingAsset: stringToHex("MIN_ADA_USDC_LP"),
      strategist: STRATEGIST_SCRIPT,
    };
    const u1 = makeVaultUtxo(TREASURY_ADDRESS, "aa".repeat(28), adaDatum, 102_000_000n);
    const u2 = makeVaultUtxo(TREASURY_ADDRESS, "aa".repeat(28), lpDatum, 2_000_000n);
    expect(vaultDatumFromUtxo(u1)).toEqual(adaDatum);
    expect(vaultDatumFromUtxo(u2)).toEqual(lpDatum);
  });
});

describe("ContractsLibrary SmartWallet treasury derivation", () => {
  it("derives SmartWallet script, spendingLimit, feeCap, and initialDatum", () => {
    const settingsRef = walletConfigSettingsRefFor(SETTINGS_DEPLOYMENT, 0);
    const derived = deriveTreasuryWallet({
      seedUtxo: SEED_UTXO,
      walletSettingsRef: settingsRef,
      walletTokenNameHex: stringToHex("LATTE_TREASURY"),
      admin: STRATEGIST_KEY,
      maxSpendLovelace: 50_000_000,
      maxFeeLovelace: 2_000_000,
      networkId: 0,
    });
    expect(derived.walletPolicyId).toMatch(/^[0-9a-f]{56}$/);
    expect(derived.walletAddress.startsWith("addr_test1")).toBe(true);
    expect(derived.registerScripts).toHaveLength(2);
    expect(derived.initialDatum.spenders).toHaveLength(2);
    expect(derived.initialDatum.depositors).toEqual([]);
  });
});

describe.runIf(bundled)("liquidVaultScript and transaction parts", () => {
  const settingsRef = vaultSettingsRefFor(SETTINGS_DEPLOYMENT, 0);

  it("derives enterprise and staked script addresses deterministically", () => {
    const enterprise = liquidVaultScript({
      seedUtxo: SEED_UTXO,
      settings: settingsRef,
      networkId: 0,
    });
    const staked = liquidVaultScript({
      seedUtxo: SEED_UTXO,
      settings: settingsRef,
      stakeCredentialHash: STAKE_KEY_HASH,
      networkId: 0,
    });
    expect(enterprise.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(enterprise.policyId).toBe(staked.policyId);
    expect(enterprise.address.startsWith("addr_test1w")).toBe(true);
    expect(staked.address.startsWith("addr_test1z")).toBe(true);
    expect(enterprise.vaultNftUnit).toBe(enterprise.policyId + VAULT_NFT_NAME_HEX);
    expect(enterprise.shareUnit).toBe(enterprise.policyId + SHARE_TOKEN_NAME_HEX);
  });

  it("builds valid parts for Init, Deposit, Transfer, Harvest, Redeem, ClaimFees", () => {
    const script = liquidVaultScript({
      seedUtxo: SEED_UTXO,
      settings: settingsRef,
      stakeCredentialHash: STAKE_KEY_HASH,
      networkId: 0,
    });

    expect(
      initVaultParts({
        script,
        seedUtxo: makeSeedUtxo(),
        strategist: STRATEGIST_KEY,
      }),
    ).toHaveLength(3);

    const d0: VaultDatum = {
      underlyingPolicy: "",
      underlyingAsset: "",
      accountedAssets: 0n,
      totalShares: 0n,
      accruedFees: 0n,
      strategist: STRATEGIST_KEY,
      totalYieldHarvested: 0n,
      totalFeesPaid: 0n,
    };
    const u0 = makeVaultUtxo(script.address, script.vaultNftUnit, d0, DEFAULT_VAULT_MIN_ADA);
    expect(
      depositVaultParts({
        script,
        vaultUtxo: u0,
        datum: d0,
        settingsUtxo: SOME_SETTINGS_UTXO,
        amount: 10_000_000n,
      }),
    ).toHaveLength(4);

    const d1: VaultDatum = {
      ...d0,
      accountedAssets: 100_000_000n,
      totalShares: 100_000_000_000n,
    };
    const u1 = makeVaultUtxo(script.address, script.vaultNftUnit, d1, 102_000_000n);
    expect(
      harvestVaultParts({
        script,
        vaultUtxo: u1,
        datum: d1,
        settingsUtxo: SOME_SETTINGS_UTXO,
        perfFeeBps: 1_000n,
        yieldAmount: 10_000_000n,
      }),
    ).toHaveLength(4);

    const d2: VaultDatum = {
      ...d1,
      accountedAssets: 109_000_000n,
      accruedFees: 1_000_000n,
      totalYieldHarvested: 10_000_000n,
    };
    const u2 = makeVaultUtxo(script.address, script.vaultNftUnit, d2, 112_000_000n);
    expect(
      redeemVaultParts({
        script,
        vaultUtxo: u2,
        datum: d2,
        settingsUtxo: SOME_SETTINGS_UTXO,
        exitFeeBps: 25n,
        shares: 50_000_000_000n,
      }),
    ).toHaveLength(4);

    expect(
      claimFeesParts({
        script,
        vaultUtxo: u2,
        datum: d2,
        settingsUtxo: SOME_SETTINGS_UTXO,
        treasuryAddress: TREASURY_ADDRESS,
      }),
    ).toHaveLength(4);

    expect(
      transferSharesParts({
        shareUnit: script.shareUnit,
        quantity: 1_000n,
        recipientAddress: TREASURY_ADDRESS,
      }),
    ).toHaveLength(1);
  });

  it("rejects invalid inputs early in part builders", () => {
    const script = liquidVaultScript({
      seedUtxo: SEED_UTXO,
      settings: settingsRef,
      networkId: 0,
    });
    const d0: VaultDatum = {
      underlyingPolicy: "",
      underlyingAsset: "",
      accountedAssets: 0n,
      totalShares: 0n,
      accruedFees: 0n,
      strategist: STRATEGIST_KEY,
      totalYieldHarvested: 0n,
      totalFeesPaid: 0n,
    };
    const u0 = makeVaultUtxo(script.address, script.vaultNftUnit, d0, DEFAULT_VAULT_MIN_ADA);

    expect(() =>
      depositVaultParts({
        script,
        vaultUtxo: u0,
        datum: d0,
        settingsUtxo: SOME_SETTINGS_UTXO,
        amount: 0n,
      }),
    ).toThrow(/positive/);

    expect(() =>
      claimFeesParts({
        script,
        vaultUtxo: u0,
        datum: d0,
        settingsUtxo: SOME_SETTINGS_UTXO,
        treasuryAddress: TREASURY_ADDRESS,
      }),
    ).toThrow(/No accrued fees/);
  });

  it("composes multi-vault deposits sharing one Settings ref input and combined recipient output", () => {
    const adaScript = liquidVaultScript({
      seedUtxo: SEED_UTXO,
      settings: settingsRef,
      networkId: 0,
    });
    const lpScript = liquidVaultScript({
      seedUtxo: { txHash: "bb".repeat(32), outputIndex: 1 },
      settings: settingsRef,
      networkId: 0,
    });
    const adaDatum: VaultDatum = {
      underlyingPolicy: "",
      underlyingAsset: "",
      accountedAssets: 0n,
      totalShares: 0n,
      accruedFees: 0n,
      strategist: STRATEGIST_KEY,
      totalYieldHarvested: 0n,
      totalFeesPaid: 0n,
    };
    const lpPolicy = "22".repeat(28);
    const lpAsset = stringToHex("MIN_ADA_USDC_LP");
    const lpDatum: VaultDatum = {
      ...adaDatum,
      underlyingPolicy: lpPolicy,
      underlyingAsset: lpAsset,
    };
    const adaUtxo = makeVaultUtxo(adaScript.address, adaScript.vaultNftUnit, adaDatum, DEFAULT_VAULT_MIN_ADA);
    const lpUtxo = makeVaultUtxo(lpScript.address, lpScript.vaultNftUnit, lpDatum, DEFAULT_VAULT_MIN_ADA);
    const foreignPolicy = "cc".repeat(28);
    const foreignAssetHex = stringToHex("LATTE_ZAP_RECEIPT");
    const foreignUnit = `${foreignPolicy}${foreignAssetHex}`;

    const composed = composeMultiVaultDepositParts({
      vaults: [
        { script: adaScript, vaultUtxo: adaUtxo, datum: adaDatum, amount: 2_000_000n, label: "ada" },
        { script: lpScript, vaultUtxo: lpUtxo, datum: lpDatum, amount: 50n, label: "lp" },
      ],
      settingsUtxo: SOME_SETTINGS_UTXO,
      shareRecipient: {
        address: TREASURY_ADDRESS,
        minLovelace: 2_500_000n,
        extraAssets: { [foreignUnit]: 1n },
      },
    });

    // 2 * (spend + mint + continuing output) + 1 shared settings ref + 1 recipient output = 8 parts.
    expect(composed.parts).toHaveLength(8);
    expect(composed.sharesOutByLabel.ada).toBe(2_000_000_000n);
    expect(composed.sharesOutByLabel.lp).toBe(50_000n);
    expect(composed.parts.filter((p) => p.kind === "referenceInput")).toHaveLength(1);
    const recipientPart = composed.parts.find(
      (p) => p.kind === "output" && p.label === "composedRecipient",
    ) as
      | {
          kind: "output";
          output: {
            amount: { coin: string; multiasset?: Record<string, Record<string, string>> };
          };
        }
      | undefined;
    expect(recipientPart).toBeDefined();
    expect(recipientPart?.output.amount.coin).toBe("2500000");
    expect(recipientPart?.output.amount.multiasset?.[adaScript.policyId]?.["5348415245"]).toBe(
      "2000000000",
    );
    expect(recipientPart?.output.amount.multiasset?.[lpScript.policyId]?.["5348415245"]).toBe(
      "50000",
    );
    expect(recipientPart?.output.amount.multiasset?.[foreignPolicy]?.[foreignAssetHex]).toBe("1");
  });
});

import {
  applyParamsToScript,
  type Asset,
  type Data,
  deserializeDatum,
  mConStr,
  mConStr0,
  mConStr1,
  mConStr2,
  mint,
  output,
  type PartEntry,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  stringToHex,
  type UTxO,
} from "@meshsdk/core";
import {
  authorizationParts,
  type Credential,
  credentialToData,
  outputRefToData,
  type ScriptAuthorizer,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  findValidator,
  LANGUAGE_VERSION,
  type SeedUtxo,
  type SettingsRef,
} from "./contract.js";
import { BPS_DENOM } from "./vault-settings.js";

// Browser-safe off-chain bindings for Latte's ERC-4626-style Liquid Vault.
// Mirrors `on-chain/validators/liquid_vault.ak` and `spec/liquid_vault.md`.

export const VAULT_NFT_NAME_HEX = stringToHex("VAULT");
export const SHARE_TOKEN_NAME_HEX = stringToHex("SHARE");

export const VIRTUAL_SHARES = 1_000n;
export const VIRTUAL_ASSETS = 1n;

export const DEFAULT_VAULT_MIN_ADA = 2_000_000n;
export const VAULT_MIN_PAYOUT_ADA = 2_000_000n;

// ------------------------------------------------------------------ Math

export function ceilBps(amount: bigint, bps: bigint): bigint {
  if (bps <= 0n || amount <= 0n) return 0n;
  return (amount * bps + BPS_DENOM - 1n) / BPS_DENOM;
}

export function previewDeposit(
  amount: bigint,
  accountedAssets: bigint,
  totalShares: bigint,
): bigint {
  if (amount <= 0n) return 0n;
  return (amount * (totalShares + VIRTUAL_SHARES)) / (accountedAssets + VIRTUAL_ASSETS);
}

export function previewRedeem(
  shares: bigint,
  accountedAssets: bigint,
  totalShares: bigint,
): bigint {
  if (shares <= 0n || shares > totalShares) return 0n;
  return (shares * (accountedAssets + VIRTUAL_ASSETS)) / (totalShares + VIRTUAL_SHARES);
}

/**
 * Underlying base units redeemable per `VIRTUAL_SHARES` (1,000 raw share units =
 * 1 initial unit of underlying), scaled by `scale` (default 1e6).
 */
export function sharePriceScaled(
  accountedAssets: bigint,
  totalShares: bigint,
  scale = 1_000_000n,
): bigint {
  return (
    ((accountedAssets + VIRTUAL_ASSETS) * VIRTUAL_SHARES * scale) /
    (totalShares + VIRTUAL_SHARES)
  );
}

// ------------------------------------------------------------------ Types

export type VaultConfig = {
  seedUtxo: SeedUtxo;
  settings: SettingsRef;
  stakeCredentialHash?: string;
  isScriptStakeCredential?: boolean;
  networkId?: 0 | 1;
};

export type VaultScript = {
  code: string;
  version: typeof LANGUAGE_VERSION;
  policyId: string;
  address: string;
  vaultNftUnit: string;
  shareUnit: string;
};

export type VaultDatum = {
  underlyingPolicy: string;
  underlyingAsset: string;
  accountedAssets: bigint;
  totalShares: bigint;
  accruedFees: bigint;
  strategist: Credential;
  totalYieldHarvested: bigint;
  totalFeesPaid: bigint;
};

export function isAdaVault(
  d: Pick<VaultDatum, "underlyingPolicy" | "underlyingAsset">,
): boolean {
  return d.underlyingPolicy === "" && d.underlyingAsset === "";
}

export function underlyingUnitOf(
  d: Pick<VaultDatum, "underlyingPolicy" | "underlyingAsset">,
): string {
  return isAdaVault(d) ? "lovelace" : d.underlyingPolicy + d.underlyingAsset;
}

// ------------------------------------------------------------------ Script

export function liquidVaultCompiledCode(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Run `just build` at the project root first.",
    );
  }
  return findValidator(bundledBlueprint, "liquid_vault.spend");
}

export function liquidVaultScript(config: VaultConfig): VaultScript {
  const code = applyParamsToScript(liquidVaultCompiledCode(), [
    outputRefToData(config.seedUtxo),
    config.settings.policyId,
    config.settings.tokenName,
  ]);
  const script = { code, version: LANGUAGE_VERSION };
  const policyId = resolveScriptHash(code, LANGUAGE_VERSION);
  const { address } = serializePlutusScript(
    script,
    config.stakeCredentialHash,
    config.networkId ?? 0,
    config.isScriptStakeCredential ?? false,
  );
  return {
    ...script,
    policyId,
    address,
    vaultNftUnit: policyId + VAULT_NFT_NAME_HEX,
    shareUnit: policyId + SHARE_TOKEN_NAME_HEX,
  };
}

// ------------------------------------------------------------------ Encoders

export const initVaultMintRedeemer = (): Data => mConStr0([]);
export const syncSharesMintRedeemer = (): Data => mConStr1([]);

export const depositRedeemer = (amount: bigint): Data => mConStr0([amount]);
export const redeemRedeemer = (shares: bigint): Data => mConStr1([shares]);
export const harvestRedeemer = (yieldAmount: bigint): Data => mConStr2([yieldAmount]);
export const claimFeesRedeemer = (): Data => mConStr(3, []);

export function vaultDatumToData(d: VaultDatum): Data {
  return mConStr0([
    d.underlyingPolicy,
    d.underlyingAsset,
    d.accountedAssets,
    d.totalShares,
    d.accruedFees,
    credentialToData(d.strategist),
    d.totalYieldHarvested,
    d.totalFeesPaid,
  ]);
}

type DatumJson =
  | { constructor: number | bigint; fields: DatumJson[] }
  | { bytes: string }
  | { int: number | bigint };

function constr(d: DatumJson, what: string): { tag: number; fields: DatumJson[] } {
  if (!("fields" in d)) {
    throw new Error(`Malformed vault datum: ${what} is not a constructor.`);
  }
  return { tag: Number(d.constructor), fields: d.fields };
}

function bytes(d: DatumJson, what: string): string {
  if (!("bytes" in d)) {
    throw new Error(`Malformed vault datum: ${what} is not bytes.`);
  }
  return d.bytes;
}

function int(d: DatumJson, what: string): bigint {
  if (!("int" in d)) {
    throw new Error(`Malformed vault datum: ${what} is not an integer.`);
  }
  return BigInt(d.int);
}

function credential(d: DatumJson, what: string): Credential {
  const c = constr(d, what);
  const hash = bytes(c.fields[0], what);
  if (c.tag === 0) return { kind: "key", hash };
  if (c.tag === 1) return { kind: "script", hash };
  throw new Error(`Malformed vault datum: ${what} has an unknown credential tag.`);
}

export function vaultDatumFromUtxo(utxo: UTxO): VaultDatum {
  if (!utxo.output.plutusData) {
    throw new Error("Not a vault UTxO: missing inline datum.");
  }
  const d = constr(
    deserializeDatum(utxo.output.plutusData) as DatumJson,
    "VaultDatum",
  );
  if (d.tag !== 0 || d.fields.length !== 8) {
    throw new Error("Malformed vault datum: expected 8-field VaultDatum.");
  }
  return {
    underlyingPolicy: bytes(d.fields[0], "underlying_policy"),
    underlyingAsset: bytes(d.fields[1], "underlying_asset"),
    accountedAssets: int(d.fields[2], "accounted_assets"),
    totalShares: int(d.fields[3], "total_shares"),
    accruedFees: int(d.fields[4], "accrued_fees"),
    strategist: credential(d.fields[5], "strategist"),
    totalYieldHarvested: int(d.fields[6], "total_yield_harvested"),
    totalFeesPaid: int(d.fields[7], "total_fees_paid"),
  };
}

// ------------------------------------------------------------------ Value helpers

function adjustVaultValue(
  amount: Asset[],
  deltaUnit: string,
  delta: bigint,
): Record<string, bigint> {
  const record: Record<string, bigint> = {};
  for (const a of amount) {
    record[a.unit] = (record[a.unit] ?? 0n) + BigInt(a.quantity);
  }
  const next = (record[deltaUnit] ?? 0n) + delta;
  if (next < 0n) {
    throw new Error(
      `Vault UTxO lacks ${deltaUnit} for delta ${delta} (has ${record[deltaUnit] ?? 0n}).`,
    );
  }
  if (next === 0n && deltaUnit !== "lovelace") {
    delete record[deltaUnit];
  } else {
    record[deltaUnit] = next;
  }
  return record;
}

// ------------------------------------------------------------------ Tx Parts

export type InitVaultParams = {
  script: VaultScript;
  seedUtxo: UTxO;
  underlyingPolicy?: string;
  underlyingAsset?: string;
  strategist: Credential;
  initialLovelace?: bigint;
};

export function initVaultParts(p: InitVaultParams): PartEntry[] {
  const underlyingPolicy = p.underlyingPolicy ?? "";
  const underlyingAsset = p.underlyingAsset ?? "";
  if (underlyingPolicy === "" && underlyingAsset !== "") {
    throw new Error("ADA vaults must have an empty underlyingAsset.");
  }
  if (underlyingPolicy === p.script.policyId) {
    throw new Error("Vault cannot wrap its own share/NFT policy.");
  }
  const initialDatum: VaultDatum = {
    underlyingPolicy,
    underlyingAsset,
    accountedAssets: 0n,
    totalShares: 0n,
    accruedFees: 0n,
    strategist: p.strategist,
    totalYieldHarvested: 0n,
    totalFeesPaid: 0n,
  };
  return [
    spend.pubKey({ utxo: p.seedUtxo, label: "seed" }),
    mint.plutus({
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: initVaultMintRedeemer() },
      assets: { [VAULT_NFT_NAME_HEX]: 1n },
    }),
    output({
      address: p.script.address,
      value: {
        lovelace: p.initialLovelace ?? DEFAULT_VAULT_MIN_ADA,
        [p.script.vaultNftUnit]: 1n,
      },
      datum: { type: "inline", data: vaultDatumToData(initialDatum) },
      label: "vault",
    }),
  ];
}

export type DepositVaultParams = {
  script: VaultScript;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  settingsUtxo: UTxO;
  amount: bigint;
};

export function depositVaultParts(p: DepositVaultParams): PartEntry[] {
  if (p.amount <= 0n) {
    throw new Error("Deposit amount must be positive.");
  }
  const sharesOut = previewDeposit(
    p.amount,
    p.datum.accountedAssets,
    p.datum.totalShares,
  );
  if (sharesOut <= 0n) {
    throw new Error("Deposit amount is too small to mint at least 1 share unit.");
  }
  const nextDatum: VaultDatum = {
    ...p.datum,
    accountedAssets: p.datum.accountedAssets + p.amount,
    totalShares: p.datum.totalShares + sharesOut,
  };
  const nextValue = adjustVaultValue(
    p.vaultUtxo.output.amount,
    underlyingUnitOf(p.datum),
    p.amount,
  );
  return [
    spend.plutus({
      utxo: p.vaultUtxo,
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: depositRedeemer(p.amount) },
      label: "vault",
    }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    mint.plutus({
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: syncSharesMintRedeemer() },
      assets: { [SHARE_TOKEN_NAME_HEX]: sharesOut },
    }),
    output({
      address: p.vaultUtxo.output.address,
      value: nextValue,
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
      label: "vault",
    }),
  ];
}

export type RedeemVaultParams = {
  script: VaultScript;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  settingsUtxo: UTxO;
  exitFeeBps: bigint;
  shares: bigint;
};

export function redeemVaultParts(p: RedeemVaultParams): PartEntry[] {
  if (p.shares <= 0n || p.shares > p.datum.totalShares) {
    throw new Error("Shares to redeem must be between 1 and totalShares.");
  }
  const gross = previewRedeem(
    p.shares,
    p.datum.accountedAssets,
    p.datum.totalShares,
  );
  if (gross <= 0n || gross > p.datum.accountedAssets) {
    throw new Error("Redemption rounds to zero underlying assets.");
  }
  const fee = ceilBps(gross, p.exitFeeBps);
  const netOut = gross - fee;
  const nextDatum: VaultDatum = {
    ...p.datum,
    accountedAssets: p.datum.accountedAssets - gross,
    totalShares: p.datum.totalShares - p.shares,
    accruedFees: p.datum.accruedFees + fee,
  };
  const nextValue = adjustVaultValue(
    p.vaultUtxo.output.amount,
    underlyingUnitOf(p.datum),
    -netOut,
  );
  return [
    spend.plutus({
      utxo: p.vaultUtxo,
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: redeemRedeemer(p.shares) },
      label: "vault",
    }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    mint.plutus({
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: syncSharesMintRedeemer() },
      assets: { [SHARE_TOKEN_NAME_HEX]: -p.shares },
    }),
    output({
      address: p.vaultUtxo.output.address,
      value: nextValue,
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
      label: "vault",
    }),
  ];
}

export type HarvestVaultParams = {
  script: VaultScript;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  settingsUtxo: UTxO;
  perfFeeBps: bigint;
  yieldAmount: bigint;
  authorizer?: ScriptAuthorizer;
};

export function harvestVaultParts(p: HarvestVaultParams): PartEntry[] {
  if (p.yieldAmount <= 0n) {
    throw new Error("Harvest yieldAmount must be positive.");
  }
  const fee = ceilBps(p.yieldAmount, p.perfFeeBps);
  const netYield = p.yieldAmount - fee;
  const nextDatum: VaultDatum = {
    ...p.datum,
    accountedAssets: p.datum.accountedAssets + netYield,
    accruedFees: p.datum.accruedFees + fee,
    totalYieldHarvested: p.datum.totalYieldHarvested + p.yieldAmount,
  };
  const nextValue = adjustVaultValue(
    p.vaultUtxo.output.amount,
    underlyingUnitOf(p.datum),
    p.yieldAmount,
  );
  return [
    spend.plutus({
      utxo: p.vaultUtxo,
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: harvestRedeemer(p.yieldAmount) },
      label: "vault",
    }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    authorizationParts(p.datum.strategist, p.authorizer),
    output({
      address: p.vaultUtxo.output.address,
      value: nextValue,
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
      label: "vault",
    }),
  ];
}

export type ClaimFeesParams = {
  script: VaultScript;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  settingsUtxo: UTxO;
  treasuryAddress: string;
};

export function claimFeesParts(p: ClaimFeesParams): PartEntry[] {
  const fees = p.datum.accruedFees;
  if (fees <= 0n) {
    throw new Error("No accrued fees available to claim.");
  }
  const nextDatum: VaultDatum = {
    ...p.datum,
    accruedFees: 0n,
    totalFeesPaid: p.datum.totalFeesPaid + fees,
  };
  const unit = underlyingUnitOf(p.datum);
  const nextValue = adjustVaultValue(p.vaultUtxo.output.amount, unit, -fees);
  const treasuryValue: Record<string, bigint> = isAdaVault(p.datum)
    ? { lovelace: fees > VAULT_MIN_PAYOUT_ADA ? fees : VAULT_MIN_PAYOUT_ADA }
    : { lovelace: VAULT_MIN_PAYOUT_ADA, [unit]: fees };
  return [
    spend.plutus({
      utxo: p.vaultUtxo,
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: claimFeesRedeemer() },
      label: "vault",
    }),
    referenceInput({ utxo: p.settingsUtxo, label: "settings" }),
    output({
      address: p.vaultUtxo.output.address,
      value: nextValue,
      datum: { type: "inline", data: vaultDatumToData(nextDatum) },
      label: "vault",
    }),
    output({
      address: p.treasuryAddress,
      value: treasuryValue,
      datum: { type: "inline", data: outputRefToData(p.vaultUtxo.input) },
      label: "treasuryFees",
    }),
  ];
}

export type TransferSharesParams = {
  shareUnit: string;
  quantity: bigint;
  recipientAddress: string;
  minLovelace?: bigint;
};

export function transferSharesParts(p: TransferSharesParams): PartEntry[] {
  if (p.quantity <= 0n) {
    throw new Error("Transfer quantity must be positive.");
  }
  return [
    output({
      address: p.recipientAddress,
      value: {
        lovelace: p.minLovelace ?? VAULT_MIN_PAYOUT_ADA,
        [p.shareUnit]: p.quantity,
      },
      label: "shareTransfer",
    }),
  ];
}

export type ComposableVaultLeg = {
  script: VaultScript;
  vaultUtxo: UTxO;
  datum: VaultDatum;
  amount: bigint;
  label: string;
};

export type ComposeMultiVaultDepositParams = {
  vaults: ComposableVaultLeg[];
  settingsUtxo: UTxO;
  shareRecipient?: {
    address: string;
    minLovelace?: bigint;
    extraAssets?: Record<string, bigint>;
  };
};

/**
 * Composes deposits across multiple Liquid Vaults (and optionally an external
 * protocol output / mint in the same transaction) while attaching the shared
 * `Settings` reference UTxO once.
 */
export function composeMultiVaultDepositParts(
  p: ComposeMultiVaultDepositParams,
): { parts: PartEntry[]; sharesOutByLabel: Record<string, bigint> } {
  if (p.vaults.length === 0) {
    throw new Error("At least one vault leg is required.");
  }
  const parts: PartEntry[] = [];
  const sharesOutByLabel: Record<string, bigint> = {};
  const recipientValue: Record<string, bigint> = {
    lovelace: p.shareRecipient?.minLovelace ?? VAULT_MIN_PAYOUT_ADA,
    ...(p.shareRecipient?.extraAssets ?? {}),
  };

  for (const leg of p.vaults) {
    if (leg.amount <= 0n) {
      throw new Error(`Deposit amount for ${leg.label} must be positive.`);
    }
    const sharesOut = previewDeposit(
      leg.amount,
      leg.datum.accountedAssets,
      leg.datum.totalShares,
    );
    if (sharesOut <= 0n) {
      throw new Error(
        `Deposit amount for ${leg.label} is too small to mint at least 1 share unit.`,
      );
    }
    sharesOutByLabel[leg.label] = sharesOut;
    const nextDatum: VaultDatum = {
      ...leg.datum,
      accountedAssets: leg.datum.accountedAssets + leg.amount,
      totalShares: leg.datum.totalShares + sharesOut,
    };
    const nextValue = adjustVaultValue(
      leg.vaultUtxo.output.amount,
      underlyingUnitOf(leg.datum),
      leg.amount,
    );
    parts.push(
      spend.plutus({
        utxo: leg.vaultUtxo,
        script: { code: leg.script.code, version: leg.script.version },
        redeemer: { data: depositRedeemer(leg.amount) },
        label: `${leg.label}-in`,
      }),
      mint.plutus({
        script: { code: leg.script.code, version: leg.script.version },
        redeemer: { data: syncSharesMintRedeemer() },
        assets: { [SHARE_TOKEN_NAME_HEX]: sharesOut },
      }),
      output({
        address: leg.vaultUtxo.output.address,
        value: nextValue,
        datum: { type: "inline", data: vaultDatumToData(nextDatum) },
        label: `${leg.label}-out`,
      }),
    );
    recipientValue[leg.script.shareUnit] =
      (recipientValue[leg.script.shareUnit] ?? 0n) + sharesOut;
  }

  parts.push(referenceInput({ utxo: p.settingsUtxo, label: "settings" }));

  if (p.shareRecipient) {
    parts.push(
      output({
        address: p.shareRecipient.address,
        value: recipientValue,
        label: "composedRecipient",
      }),
    );
  }
  return { parts, sharesOutByLabel };
}

import {
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  mConStr1,
  networkConfig,
  resolveScriptHash,
  serializeAddressObj,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  addressToData,
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import { findSettingsUtxo, type SettingsRef } from "./contract.js";
import {
  chainTime,
  PROPOSE_TTL_MS,
  type SettingsDeployment,
  type SettingsInput,
} from "./settings.js";

// Browser-safe off-chain bindings for Latte's Liquid Vault protocol settings,
// stored in a contracts-library `settings_typed` UTxO (`VaultProtocolSettings`).

export const BPS_DENOM = 10_000n;
export const MAX_PERF_FEE_BPS = 3_000n;
export const MAX_EXIT_FEE_BPS = 500n;

export type VaultSettingsParams = {
  paused: boolean;
  perfFeeBps: bigint;
  exitFeeBps: bigint;
  treasury: string;
};

export type VaultSettingsState = {
  current: VaultSettingsParams;
  pending: { params: VaultSettingsParams; applyAfter: number } | null;
};

export function vaultSettingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

export function vaultSettingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(vaultSettingsParams(deployment));
}

export function vaultSettingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = vaultSettingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/**
 * Validate fee bounds and encode `VaultProtocolSettings { params }` as
 * `Constr 0 [Constr 0 [Bool, Int, Int, Address]]` for `settingsTypedScript`.
 */
export function vaultProtocolSettingsData(p: VaultSettingsParams): Data {
  if (p.perfFeeBps < 0n || p.perfFeeBps > MAX_PERF_FEE_BPS) {
    throw new Error(
      `perfFeeBps must be between 0 and ${MAX_PERF_FEE_BPS} (got ${p.perfFeeBps}).`,
    );
  }
  if (p.exitFeeBps < 0n || p.exitFeeBps > MAX_EXIT_FEE_BPS) {
    throw new Error(
      `exitFeeBps must be between 0 and ${MAX_EXIT_FEE_BPS} (got ${p.exitFeeBps}).`,
    );
  }
  return mConStr0([
    mConStr0([
      p.paused ? mConStr1([]) : mConStr0([]),
      p.perfFeeBps,
      p.exitFeeBps,
      addressToData(p.treasury),
    ]),
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint"
    ? Number(index)
    : null;
}

function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

function decodeVaultParams(
  value: PlutusJson | undefined,
  networkId: 0 | 1,
): VaultSettingsParams {
  if (constrIndex(value) !== 0 || !value?.fields?.length) {
    throw new Error("Settings value is not a VaultProtocolSettings record");
  }
  const inner = value.fields[0];
  if (constrIndex(inner) !== 0 || (inner?.fields?.length ?? 0) !== 4) {
    throw new Error("Settings value is not a VaultSettingsParams record");
  }
  const [pausedRaw, perfRaw, exitRaw, treasuryRaw] = inner!.fields!;
  const pausedFlag = constrIndex(pausedRaw);
  if (pausedFlag !== 0 && pausedFlag !== 1) {
    throw new Error("Malformed pause_protocol flag in VaultSettingsParams");
  }
  if (perfRaw?.int === undefined || exitRaw?.int === undefined) {
    throw new Error("Malformed fee bps in VaultSettingsParams");
  }
  const treasury = serializeAddressObj(treasuryRaw as never, networkId);
  return {
    paused: pausedFlag === 1,
    perfFeeBps: BigInt(perfRaw.int),
    exitFeeBps: BigInt(exitRaw.int),
    treasury,
  };
}

/** Decode the Vault Settings UTxO's inline datum. */
export function decodeVaultSettings(
  datumCbor: string,
  networkId: 0 | 1 = 0,
): { state: VaultSettingsState; datum: SettingsDatum } {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [currentRaw, nextRaw, nextApplyRaw] = json.fields ?? [];
  const current = decodeVaultParams(currentRaw, networkId);
  const nextValue = decodeOption(nextRaw);
  const nextApplyValue = decodeOption(nextApplyRaw);
  const pending =
    nextValue && nextApplyValue?.int !== undefined
      ? {
          params: decodeVaultParams(nextValue, networkId),
          applyAfter: Number(nextApplyValue.int),
        }
      : null;
  return {
    state: { current, pending },
    datum: {
      current: vaultProtocolSettingsData(current),
      next: pending ? vaultProtocolSettingsData(pending.params) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) {
    throw new Error("The wallet's change address has no payment key");
  }
  return pubKeyHash;
}

/**
 * Launch a new `VaultProtocolSettings` instance owned by `input.wallet`.
 */
export async function launchVaultSettings(
  input: SettingsInput & { params: VaultSettingsParams; applyDelay?: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? 0,
  };

  const parts = launchParts({
    script: vaultSettingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: vaultProtocolSettingsData(input.params),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
    minUtxoLovelace: 2_000_000n,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment };
}

/** Drive a launched `VaultProtocolSettings` instance (read, propose, apply). */
export class VaultProtocolSettingsClient {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly networkId: 0 | 1;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.ref = vaultSettingsRefFor(input.deployment, this.networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  async fetch(): Promise<{
    utxo: UTxO;
    state: VaultSettingsState;
    datum: SettingsDatum;
  }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(
        `Vault settings UTxO not found at ${this.ref.address}. Launch it first.`,
      );
    }
    return { utxo, ...decodeVaultSettings(utxo.output.plutusData!, this.networkId) };
  }

  async read(): Promise<VaultSettingsState> {
    return (await this.fetch()).state;
  }

  async propose(
    newParams: VaultSettingsParams,
    now?: number,
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: PROPOSE_TTL_MS,
    };
    const parts = proposeParts({
      ...timing,
      script: vaultSettingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: vaultProtocolSettingsData(newParams),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: vaultSettingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}

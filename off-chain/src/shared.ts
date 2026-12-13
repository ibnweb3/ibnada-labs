import type {
  IFetcher,
  ISubmitter,
  NetworkInput,
  TxWallet,
  UTxO,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/** CIP-57 blueprint subset read by Latte's off-chain validator loaders. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Reference to a spent one-shot UTxO parameterizing a vault, treasury, or Settings instance. */
export type SeedUtxo = {
  txHash: string;
  outputIndex: number;
};

/** On-chain location and asset identifier for a ContractsLibrary `Settings` UTxO. */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/** Chain provider capable of both querying UTxOs/chain state and submitting transactions. */
export type LatteProvider = IFetcher & ISubmitter;

/** How long a Settings proposal transaction remains valid before apply waits for it to end. */
export const PROPOSE_TTL_MS = 180_000;

/** Latest block timestamp in POSIX milliseconds. */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}

/** Everything needed to re-derive a deployed ContractsLibrary `Settings` instance. */
export type SettingsDeployment = {
  seedUtxo: SeedUtxo;
  authKeyHash: string;
  applyDelay: number;
};

/** Common wallet/provider parameters accepted by Settings governance helpers. */
export type SettingsInput = {
  provider: LatteProvider;
  wallet: TxWallet;
  network: NetworkInput;
};

/** The CIP-57 blueprint inlined at build time, or null before the first build. */
export { bundledBlueprint };

/** Whether a CIP-57 blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** Look up a validator's compiled CBOR by exact title or `.<validator>.<purpose>` suffix. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

/** Fetch the UTxO carrying the Settings NFT at `settings.address`, or undefined if absent. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

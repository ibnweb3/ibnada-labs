import {
  type BuiltTx,
  deserializeAddress,
  networkConfig,
  type PlutusScript,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
} from "@meshsdk/core";
import {
  type Credential,
  feeCapScript,
  launchParts,
  lovelaceSpendingLimitScript,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  type WalletConfig,
  walletConfigToData,
  type WalletDatum,
  walletDepositParts,
  walletMintParts,
  walletSpendParts,
} from "@contracts-library/meshjs";

import type { SeedUtxo, SettingsRef } from "./contract.js";
import type { SettingsDeployment, SettingsInput } from "./settings.js";

// Browser-safe ContractsLibrary Smart Wallet wiring for Latte's policy-bounded
// protocol treasury (M-of-N signers + lovelace spending limit + fee cap).

export type TreasuryWalletConfig = {
  seedUtxo: SeedUtxo;
  walletSettingsRef: SettingsRef;
  walletTokenNameHex: string;
  admin: Credential;
  maxSpendLovelace: number;
  maxFeeLovelace: number;
  networkId?: 0 | 1;
};

export type DerivedTreasuryWallet = {
  walletScript: PlutusScript;
  walletAddress: string;
  walletPolicyId: string;
  walletNftUnit: string;
  spendingLimitScript: PlutusScript;
  feeCapScript: PlutusScript;
  registerScripts: PlutusScript[];
  initialDatum: WalletDatum;
};

export function walletConfigSettingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  const script = settingsScript({
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

export async function launchWalletConfigSettings(
  input: SettingsInput & { config: WalletConfig; applyDelay?: number },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment; ref: SettingsRef }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const { pubKeyHash } = deserializeAddress(changeAddress);
  if (!pubKeyHash) throw new Error("Wallet change address has no payment key");

  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash: pubKeyHash,
    applyDelay: input.applyDelay ?? 0,
  };
  const auth = { kind: "key", hash: pubKeyHash } as const;
  const script = settingsScript({
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
  const parts = launchParts({
    script,
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: walletConfigToData(input.config),
      next: null,
      nextApply: null,
    },
    applyAuth: auth,
    networkId,
    minUtxoLovelace: 2_000_000n,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return {
    built,
    deployment,
    ref: {
      policyId: resolveScriptHash(script.code, script.version),
      tokenName: SETTINGS_TOKEN_NAME,
      address: settingsScriptAddress(script, networkId),
    },
  };
}

export function deriveTreasuryWallet(
  config: TreasuryWalletConfig,
): DerivedTreasuryWallet {
  const walletScript = smartWalletScript({
    seedUtxo: config.seedUtxo,
    settingsPolicy: config.walletSettingsRef.policyId,
    settingsTokenName: config.walletSettingsRef.tokenName,
    walletTokenName: config.walletTokenNameHex,
    admin: config.admin,
  });
  const walletPolicyId = resolveScriptHash(
    walletScript.code,
    walletScript.version,
  );
  const walletAddress = smartWalletScriptAddress(
    walletScript,
    config.networkId ?? 0,
  );
  const walletCred: Credential = { kind: "script", hash: walletPolicyId };

  const spendingLimitScript = lovelaceSpendingLimitScript({
    wallet: walletCred,
    walletTokenName: config.walletTokenNameHex,
    bound: config.maxSpendLovelace,
  });
  const capScript = feeCapScript({
    wallet: walletCred,
    walletTokenName: config.walletTokenNameHex,
    maxFee: config.maxFeeLovelace,
  });
  const registerScripts = [spendingLimitScript, capScript];
  const initialDatum: WalletDatum = {
    spenders: registerScripts.map((s) => ({
      scriptHash: resolveScriptHash(s.code, s.version),
      data: 0,
    })),
    depositors: [],
  };

  return {
    walletScript,
    walletAddress,
    walletPolicyId,
    walletNftUnit: walletPolicyId + config.walletTokenNameHex,
    spendingLimitScript,
    feeCapScript: capScript,
    registerScripts,
    initialDatum,
  };
}

export {
  walletDepositParts as depositTreasuryWalletParts,
  walletMintParts as mintTreasuryWalletParts,
  walletSpendParts as spendTreasuryWalletParts,
};

import preprodDeployment from "../../../deployments/preprod.json";

export type VaultDescriptor = {
  id: "ada" | "lp";
  name: string;
  ticker: string;
  underlyingSymbol: string;
  underlyingDecimals: number;
  shareDecimals: number;
  policyId: string;
  scriptAddress: string;
  vaultNftUnit: string;
  shareUnit: string;
  underlyingPolicy: string;
  underlyingAsset: string;
  seedUtxo: { txHash: string; outputIndex: number };
  transactions: Record<string, string>;
};

const lv = preprodDeployment.liquidVault;

export const PREPROD_DEPLOYMENT = {
  deployedAt: lv.deployedAt,
  validator: lv.validator,
  settings: lv.settings,
  smartWalletTreasury: lv.smartWalletTreasury,
  adaTransactions: lv.adaVault.transactions,
  adaSharePriceAfterHarvestScaled: BigInt(lv.adaVault.sharePriceAfterHarvestScaled),
  lpTransactions: lv.lpVault.transactions,
  lpSharePriceAfterHarvestScaled: BigInt(lv.lpVault.sharePriceAfterHarvestScaled),
  composableZap: lv.composableZap,
  vaults: [
    {
      id: "ada",
      name: "ADA Liquid Vault",
      ticker: "lADA",
      underlyingSymbol: "ADA",
      underlyingDecimals: 6,
      shareDecimals: 9,
      policyId: lv.adaVault.policyId,
      scriptAddress: lv.adaVault.scriptAddress,
      vaultNftUnit: lv.adaVault.vaultNftUnit,
      shareUnit: lv.adaVault.shareUnit,
      underlyingPolicy: "",
      underlyingAsset: "",
      seedUtxo: lv.adaVault.seedUtxo,
      transactions: lv.adaVault.transactions,
    },
    {
      id: "lp",
      name: "MIN/ADA-USDC Liquid LP Vault",
      ticker: "lLP",
      underlyingSymbol: lv.lpVault.underlyingName,
      underlyingDecimals: 0,
      shareDecimals: 3,
      policyId: lv.lpVault.policyId,
      scriptAddress: lv.lpVault.scriptAddress,
      vaultNftUnit: lv.lpVault.vaultNftUnit,
      shareUnit: lv.lpVault.shareUnit,
      underlyingPolicy: lv.lpVault.underlyingPolicy,
      underlyingAsset: lv.lpVault.underlyingAsset,
      seedUtxo: lv.lpVault.seedUtxo,
      transactions: lv.lpVault.transactions,
    },
  ] satisfies VaultDescriptor[],
};

export const PREPROD_SCAN = "https://preprod.cardanoscan.io";

export function cardanoscanTx(txHash: string): string {
  return `${PREPROD_SCAN}/transaction/${txHash}`;
}

export function cardanoscanAddress(address: string): string {
  return `${PREPROD_SCAN}/address/${address}`;
}

export function cardanoscanPolicy(policyId: string): string {
  return `${PREPROD_SCAN}/tokenPolicy/${policyId}`;
}

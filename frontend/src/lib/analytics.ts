import {
  ceilBps,
  previewRedeem,
  VIRTUAL_SHARES,
} from "ibnada-labs-off-chain";

import type { LiveVaultState } from "./provider.js";

export type VaultPnLSummary = {
  shareGainBps: bigint;
  grossYieldHarvested: bigint;
  feesPaid: bigint;
  feesAccrued: bigint;
  totalProtocolFees: bigint;
  positionGross: bigint;
  positionNet: bigint;
  positionExitFee: bigint;
  positionCostAtEntry: bigint;
  positionGain: bigint;
};

export function computeVaultPnL(
  vault: LiveVaultState,
  exitFeeBps: bigint,
  walletShares: bigint,
  entryPriceScaled = 1_000_000n,
): VaultPnLSummary {
  const { datum, sharePriceScaled } = vault;
  const shareGainBps = ((sharePriceScaled - 1_000_000n) * 10_000n) / 1_000_000n;
  const grossYieldHarvested = datum.totalYieldHarvested;
  const feesPaid = datum.totalFeesPaid;
  const feesAccrued = datum.accruedFees;
  const totalProtocolFees = feesPaid + feesAccrued;

  let positionGross = 0n;
  let positionExitFee = 0n;
  let positionNet = 0n;
  let positionCostAtEntry = 0n;
  if (walletShares > 0n && datum.totalShares > 0n) {
    positionGross = previewRedeem(
      walletShares,
      datum.accountedAssets,
      datum.totalShares,
    );
    positionExitFee = ceilBps(positionGross, exitFeeBps);
    positionNet = positionGross - positionExitFee;
    positionCostAtEntry = (walletShares * entryPriceScaled) / (VIRTUAL_SHARES * 1_000_000n);
  }

  return {
    shareGainBps,
    grossYieldHarvested,
    feesPaid,
    feesAccrued,
    totalProtocolFees,
    positionGross,
    positionNet,
    positionExitFee,
    positionCostAtEntry,
    positionGain: positionNet - positionCostAtEntry,
  };
}

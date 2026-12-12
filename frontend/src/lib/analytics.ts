import {
  ceilBps,
  previewRedeem,
  VIRTUAL_SHARES,
} from "ibnada-labs-off-chain";

import { cardanoscanAddress } from "./deployments.js";
import { formatBps, formatSharePrice, formatUnits } from "./format.js";
import type { LiveVaultState, ProtocolSnapshot } from "./provider.js";

export type ScoreMetric = {
  label: string;
  score: number;
  max: 20;
  detail: string;
};

export type VaultScore = {
  metrics: ScoreMetric[];
  total: number;
  grade: "A+" | "A" | "B+" | "B" | "C";
};

export function computeVaultScore(
  vault: LiveVaultState,
  snapshot: ProtocolSnapshot,
): VaultScore {
  const { datum, sharePriceScaled, utxoLovelace, descriptor } = vault;
  const { settings, smartWalletLovelace } = snapshot;

  // 1. Share Appreciation (0-20)
  const gainRaw = sharePriceScaled > 1_000_000n ? Number(sharePriceScaled - 1_000_000n) : 0;
  const gainPct = gainRaw / 10_000; // e.g. 225_000 -> 22.5%
  const appreciationScore =
    gainPct > 0
      ? Math.min(20, Math.max(6, Math.round(gainPct * 1.6)))
      : datum.totalShares > 0n
        ? 4
        : 2;

  // 2. Harvest Activity (0-20)
  const hasHarvest = datum.totalYieldHarvested > 0n ? 10 : 0;
  const yieldRatioBonus =
    datum.accountedAssets > 0n
      ? Math.min(
          10,
          Math.round(
            (Number(datum.totalYieldHarvested) / Number(datum.accountedAssets)) * 50,
          ),
        )
      : 0;
  const harvestScore = Math.min(20, hasHarvest + yieldRatioBonus);

  // 3. Fee Efficiency (0-20)
  const perfLow = settings.perfFeeBps <= 1_000n ? 8 : settings.perfFeeBps <= 2_000n ? 5 : 2;
  const exitLow = settings.exitFeeBps <= 50n ? 8 : settings.exitFeeBps <= 200n ? 5 : 2;
  const feesSwept = datum.totalFeesPaid > 0n ? 4 : 0;
  const feeScore = Math.min(20, perfLow + exitLow + feesSwept);

  // 4. Vault Liquidity & Reserve (0-20)
  const hasTvl = datum.accountedAssets > 0n ? 8 : 0;
  const hasShares = datum.totalShares > 0n ? 6 : 0;
  const hasMinAda = utxoLovelace >= 2_000_000n ? 6 : 0;
  const liquidityScore = hasTvl + hasShares + hasMinAda;

  // 5. Security & Exit Freedom (0-20)
  const hasSettings = 5;
  const antiInflation = 5; // datum accounted_assets + virtual_shares=1000
  const redeemAlwaysOpen = 5; // Redeem does not require !pause_protocol
  const smartWalletFunded = smartWalletLovelace > 0n ? 5 : 0;
  const securityScore = hasSettings + antiInflation + redeemAlwaysOpen + smartWalletFunded;

  const metrics: ScoreMetric[] = [
    {
      label: "Share Appreciation",
      score: appreciationScore,
      max: 20,
      detail: `1 ${descriptor.ticker} = ${formatSharePrice(sharePriceScaled)} ${descriptor.underlyingSymbol} (${gainPct.toFixed(2)}% above par)`,
    },
    {
      label: "Harvest Activity",
      score: harvestScore,
      max: 20,
      detail: `${formatUnits(datum.totalYieldHarvested, descriptor.underlyingDecimals)} ${descriptor.underlyingSymbol} harvested on-chain`,
    },
    {
      label: "Fee Efficiency",
      score: feeScore,
      max: 20,
      detail: `${formatBps(settings.perfFeeBps)} perf / ${formatBps(settings.exitFeeBps)} exit · ${formatUnits(datum.totalFeesPaid, descriptor.underlyingDecimals)} ${descriptor.underlyingSymbol} swept`,
    },
    {
      label: "Liquidity & Reserve",
      score: liquidityScore,
      max: 20,
      detail: `TVL ${formatUnits(datum.accountedAssets, descriptor.underlyingDecimals)} ${descriptor.underlyingSymbol} · ${formatUnits(utxoLovelace, 6, 2)} ADA UTxO reserve`,
    },
    {
      label: "Security & Exit",
      score: securityScore,
      max: 20,
      detail: `Anti-inflation datum + pause-safe Redeem + SmartWallet (${formatUnits(smartWalletLovelace, 6, 2)} ADA)`,
    },
  ];

  const total = metrics.reduce((s, m) => s + m.score, 0);
  const grade: VaultScore["grade"] =
    total >= 90
      ? "A+"
      : total >= 80
        ? "A"
        : total >= 70
          ? "B+"
          : total >= 60
            ? "B"
            : "C";

  return { metrics, total, grade };
}

export type VaultPnLSummary = {
  shareGainBps: bigint;
  grossYieldHarvested: bigint;
  protocolFeesCollected: bigint;
  netYieldToHolders: bigint;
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
  const protocolFeesCollected = datum.totalFeesPaid + datum.accruedFees;
  const netYieldToHolders =
    grossYieldHarvested > protocolFeesCollected
      ? grossYieldHarvested - protocolFeesCollected
      : 0n;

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
    protocolFeesCollected,
    netYieldToHolders,
    positionGross,
    positionNet,
    positionExitFee,
    positionCostAtEntry,
    positionGain: positionNet - positionCostAtEntry,
  };
}

export function formatShareablePnLText(
  vault: LiveVaultState,
  score: VaultScore,
  pnl: VaultPnLSummary,
): string {
  const d = vault.descriptor;
  const gainPct = (Number(pnl.shareGainBps) / 100).toFixed(2);
  return [
    `Latte Liquid Vault — ${d.name} (${d.ticker})`,
    `Share Rate: 1 ${d.ticker} = ${formatSharePrice(vault.sharePriceScaled)} ${d.underlyingSymbol} (${Number(pnl.shareGainBps) >= 0 ? "+" : ""}${gainPct}% vs par)`,
    `Vault Score: ${score.total}/100 (${score.grade})`,
    `Accounted TVL: ${formatUnits(vault.datum.accountedAssets, d.underlyingDecimals)} ${d.underlyingSymbol}`,
    `Harvested Yield: ${formatUnits(vault.datum.totalYieldHarvested, d.underlyingDecimals)} ${d.underlyingSymbol}`,
    `Preprod Script: ${cardanoscanAddress(d.scriptAddress)}`,
  ].join("\n");
}

// ------------------------------------------------------------------ Alerts

export type VaultAlertRule = {
  id: string;
  vaultId: "ada" | "lp";
  kind: "share_price_gte" | "new_harvest";
  targetScaled?: string;
  enabled: boolean;
};

export type TriggeredAlert = {
  id: string;
  message: string;
  timestamp: string;
};

const ALERTS_STORAGE_KEY = "latte.alerts.v1";

export function loadAlertRules(): VaultAlertRule[] {
  try {
    const raw = localStorage.getItem(ALERTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as VaultAlertRule[]) : [];
  } catch {
    return [];
  }
}

export function saveAlertRules(rules: VaultAlertRule[]): void {
  try {
    localStorage.setItem(ALERTS_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // ignore storage failures
  }
}

export function evaluateAlerts(
  rules: VaultAlertRule[],
  prevSnapshot: ProtocolSnapshot | null,
  nextSnapshot: ProtocolSnapshot,
): TriggeredAlert[] {
  const triggered: TriggeredAlert[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const nextVault = nextSnapshot.vaults[rule.vaultId];
    const prevVault = prevSnapshot?.vaults[rule.vaultId] ?? null;

    if (rule.kind === "share_price_gte" && rule.targetScaled) {
      const target = BigInt(rule.targetScaled);
      const crossed =
        nextVault.sharePriceScaled >= target &&
        (prevVault === null || prevVault.sharePriceScaled < target);
      if (crossed) {
        triggered.push({
          id: `${rule.id}-${nextSnapshot.fetchedAt}`,
          message: `${nextVault.descriptor.ticker} share price reached ${formatSharePrice(nextVault.sharePriceScaled)} ${nextVault.descriptor.underlyingSymbol} (target ≥ ${formatSharePrice(target)}).`,
          timestamp: new Date(nextSnapshot.fetchedAt).toLocaleTimeString(),
        });
      }
    } else if (rule.kind === "new_harvest" && prevVault !== null) {
      if (nextVault.datum.totalYieldHarvested > prevVault.datum.totalYieldHarvested) {
        const delta =
          nextVault.datum.totalYieldHarvested - prevVault.datum.totalYieldHarvested;
        triggered.push({
          id: `${rule.id}-${nextSnapshot.fetchedAt}`,
          message: `New ${nextVault.descriptor.ticker} harvest detected: +${formatUnits(delta, nextVault.descriptor.underlyingDecimals)} ${nextVault.descriptor.underlyingSymbol} compounded.`,
          timestamp: new Date(nextSnapshot.fetchedAt).toLocaleTimeString(),
        });
      }
    }
  }
  return triggered;
}

import { useMemo, useState } from "react";

import { computeVaultScore } from "../lib/analytics.js";
import { cardanoscanAddress, cardanoscanPolicy } from "../lib/deployments.js";
import { formatSharePrice, formatUnits, shortHash } from "../lib/format.js";
import { type CurrencyMode, formatAdaOrUsd, type PriceFeed } from "../lib/price.js";
import type { LiveVaultState, ProtocolSnapshot } from "../lib/provider.js";

type CategoryFilter = "all" | "ada" | "lp" | "top_yield";

type Props = {
  vaults: LiveVaultState[];
  snapshot: ProtocolSnapshot;
  currency: CurrencyMode;
  priceFeed: PriceFeed | null;
  selectedId: "ada" | "lp";
  onSelect: (id: "ada" | "lp") => void;
};

function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <button type="button" className="btn btn-sm" onClick={() => void handleCopy()}>
      {copied ? `✓ Copied ${label}` : `Copy ${label}`}
    </button>
  );
}

export function VaultList({
  vaults,
  snapshot,
  currency,
  priceFeed,
  selectedId,
  onSelect,
}: Props) {
  const [filter, setFilter] = useState<CategoryFilter>("all");

  const visibleVaults = useMemo(() => {
    const base =
      filter === "ada"
        ? vaults.filter((v) => v.descriptor.id === "ada")
        : filter === "lp"
          ? vaults.filter((v) => v.descriptor.id === "lp")
          : [...vaults];

    if (filter === "top_yield") {
      base.sort((a, b) => Number(b.sharePriceScaled - a.sharePriceScaled));
    }
    return base;
  }, [vaults, filter]);

  return (
    <div>
      <div className="section-head" style={{ flexWrap: "wrap", gap: 8 }}>
        <h2>Preprod Liquid Vaults</h2>
        <div className="filter-row" role="group" aria-label="Vault strategy filter">
          {(
            [
              { id: "all", label: "All" },
              { id: "ada", label: "Staked ADA" },
              { id: "lp", label: "Liquid LP" },
              { id: "top_yield", label: "Top Yield" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`filter-btn ${filter === f.id ? "filter-btn-active" : ""}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="vault-stack">
        {visibleVaults.map((v) => {
          const d = v.descriptor;
          const active = v.descriptor.id === selectedId;
          const score = computeVaultScore(v, snapshot);
          return (
            <article
              key={d.id}
              className={`vault-card ${active ? "vault-card-active" : ""}`}
            >
              <button
                type="button"
                className="vault-select-btn"
                aria-pressed={active}
                onClick={() => onSelect(d.id)}
              >
                <div className="vault-top">
                  <div>
                    <div className="vault-title">
                      {d.name} ({d.ticker})
                    </div>
                    <div className="vault-sub">
                      Underlying: <span className="mono">{d.underlyingSymbol}</span> · Policy{" "}
                      <span className="mono">{shortHash(d.policyId, 8, 6)}</span>
                    </div>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "flex-end",
                      gap: 6,
                    }}
                  >
                    <span className="vault-price-badge tabular">
                      1 {d.ticker} = {formatSharePrice(v.sharePriceScaled)} {d.underlyingSymbol}
                    </span>
                    <span className="pill pill-live tabular">
                      Score {score.total}/100 ({score.grade})
                    </span>
                  </div>
                </div>

                <div className="vault-metrics tabular">
                  <div>
                    <div className="metric-k">Total Value Locked</div>
                    <div className="metric-v">
                      {d.id === "ada"
                        ? formatAdaOrUsd(v.datum.accountedAssets, currency, priceFeed)
                        : `${formatUnits(v.datum.accountedAssets, d.underlyingDecimals)} ${d.underlyingSymbol}`}
                    </div>
                  </div>
                  <div>
                    <div className="metric-k">Liquid Shares Supply</div>
                    <div className="metric-v">
                      {formatUnits(v.datum.totalShares, d.shareDecimals)} {d.ticker}
                    </div>
                  </div>
                  <div>
                    <div className="metric-k">Total Yield Earned</div>
                    <div className="metric-v">
                      {d.id === "ada"
                        ? formatAdaOrUsd(v.datum.totalYieldHarvested, currency, priceFeed)
                        : `${formatUnits(v.datum.totalYieldHarvested, d.underlyingDecimals)} ${d.underlyingSymbol}`}
                    </div>
                  </div>
                  <div>
                    <div className="metric-k">Fees Accrued / Swept</div>
                    <div className="metric-v">
                      {formatUnits(v.datum.accruedFees, d.underlyingDecimals)} /{" "}
                      {formatUnits(v.datum.totalFeesPaid, d.underlyingDecimals)}{" "}
                      {d.underlyingSymbol}
                    </div>
                  </div>
                </div>
              </button>

              <div className="vault-links">
                <CopyButton label="Address" value={d.scriptAddress} />
                <CopyButton label="Share ID" value={d.shareUnit} />
                <a href={cardanoscanAddress(d.scriptAddress)} target="_blank" rel="noreferrer">
                  Script on Cardanoscan ↗
                </a>
                <a href={cardanoscanPolicy(d.policyId)} target="_blank" rel="noreferrer">
                  Share Policy ↗
                </a>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

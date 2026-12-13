import { useEffect, useRef, useState } from "react";

import { cardanoscanAddress, cardanoscanPolicy } from "../lib/deployments.js";
import { formatSharePrice, formatUnits, shortHash } from "../lib/format.js";
import type { LiveVaultState } from "../lib/provider.js";

type Props = {
  vaults: LiveVaultState[];
  selectedId: "ada" | "lp";
  onSelect: (id: "ada" | "lp") => void;
};

function CopyButton({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
      timerRef.current = window.setTimeout(() => setStatus("idle"), 1400);
    } catch {
      setStatus("failed");
      timerRef.current = window.setTimeout(() => setStatus("idle"), 1800);
    }
  };

  return (
    <button type="button" className="btn btn-sm" onClick={() => void handleCopy()}>
      {status === "copied" ? `✓ Copied ${label}` : status === "failed" ? "Copy failed" : `Copy ${label}`}
    </button>
  );
}

export function VaultList({ vaults, selectedId, onSelect }: Props) {
  return (
    <div>
      <div className="section-head">
        <h2>Preprod Liquid Vaults</h2>
        <span style={{ fontSize: 12, color: "var(--ink-subtle)" }}>
          Select a vault to load it into the card above
        </span>
      </div>

      <div className="vault-stack">
        {vaults.map((v) => {
          const d = v.descriptor;
          const active = v.descriptor.id === selectedId;
          const unitLabel = d.id === "ada" ? "ADA" : d.underlyingSymbol;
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
                  <div className="vault-top-badges">
                    <span className="vault-price-badge tabular">
                      1 {d.ticker} = {formatSharePrice(v.sharePriceScaled)} {unitLabel}
                    </span>
                    <span className={`pill ${active ? "pill-live" : ""}`}>
                      {active ? "Selected" : "Select vault"}
                    </span>
                  </div>
                </div>

                <div className="vault-metrics tabular">
                  <div>
                    <div className="metric-k">Total Value Locked</div>
                    <div className="metric-v">
                      {formatUnits(v.datum.accountedAssets, d.underlyingDecimals)} {unitLabel}
                    </div>
                  </div>
                  <div>
                    <div className="metric-k">Liquid Shares Supply</div>
                    <div className="metric-v">
                      {formatUnits(v.datum.totalShares, d.shareDecimals)} {d.ticker}
                    </div>
                  </div>
                  <div>
                    <div className="metric-k">Gross Yield Harvested</div>
                    <div className="metric-v">
                      {formatUnits(v.datum.totalYieldHarvested, d.underlyingDecimals)} {unitLabel}
                    </div>
                  </div>
                  <div>
                    <div className="metric-k">Fees Accrued / Swept</div>
                    <div className="metric-v">
                      {formatUnits(v.datum.accruedFees, d.underlyingDecimals)} /{" "}
                      {formatUnits(v.datum.totalFeesPaid, d.underlyingDecimals)} {unitLabel}
                    </div>
                  </div>
                </div>
              </button>

              <div className="vault-links">
                <CopyButton label="Address" value={d.scriptAddress} />
                <CopyButton label="Share ID" value={d.shareUnit} />
                <a href={cardanoscanAddress(d.scriptAddress)} target="_blank" rel="noopener noreferrer">
                  Script on Cardanoscan ↗
                </a>
                <a href={cardanoscanPolicy(d.policyId)} target="_blank" rel="noopener noreferrer">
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

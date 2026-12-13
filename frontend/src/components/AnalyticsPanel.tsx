import { useId, useMemo, useState } from "react";

import {
  computeVaultPnL,
  computeVaultScore,
  formatShareablePnLText,
  type TriggeredAlert,
  type VaultAlertRule,
} from "../lib/analytics.js";
import { cardanoscanAddress } from "../lib/deployments.js";
import { formatSharePrice, formatUnits, parseUnits, shortHash } from "../lib/format.js";
import { type CurrencyMode, formatAdaOrUsd, type PriceFeed } from "../lib/price.js";
import type { LiveVaultState, ProtocolSnapshot } from "../lib/provider.js";

type AnalyticsTab = "pnl" | "score" | "alerts";

type Props = {
  snapshot: ProtocolSnapshot;
  selectedVault: LiveVaultState;
  currency: CurrencyMode;
  priceFeed: PriceFeed | null;
  walletBalances: Record<string, bigint>;
  walletConnected: boolean;
  alertRules: VaultAlertRule[];
  triggeredAlerts: TriggeredAlert[];
  browserAlertsEnabled: boolean;
  onToggleBrowserAlerts: () => Promise<void>;
  onAddAlertRule: (rule: Omit<VaultAlertRule, "id">) => void;
  onToggleAlertRule: (id: string) => void;
  onDeleteAlertRule: (id: string) => void;
};

export function AnalyticsPanel({
  snapshot,
  selectedVault,
  currency,
  priceFeed,
  walletBalances,
  walletConnected,
  alertRules,
  triggeredAlerts,
  browserAlertsEnabled,
  onToggleBrowserAlerts,
  onAddAlertRule,
  onToggleAlertRule,
  onDeleteAlertRule,
}: Props) {
  const [tab, setTab] = useState<AnalyticsTab>("pnl");
  const [entryPriceInput, setEntryPriceInput] = useState("1.000000");
  const [copiedCard, setCopiedCard] = useState(false);

  const [alertVaultId, setAlertVaultId] = useState<"ada" | "lp">(selectedVault.descriptor.id);
  const [alertKind, setAlertKind] = useState<VaultAlertRule["kind"]>("share_price_gte");
  const [alertTargetInput, setAlertTargetInput] = useState("1.250000");
  const [alertFormError, setAlertFormError] = useState<string | null>(null);
  const [alertSavedMsg, setAlertSavedMsg] = useState<string | null>(null);

  const entryInputId = useId();
  const alertVaultSelectId = useId();
  const alertKindSelectId = useId();
  const alertTargetId = useId();

  const d = selectedVault.descriptor;
  const walletShares = walletBalances[d.shareUnit] ?? 0n;
  const parsedEntryScaled = useMemo(() => {
    const parsed = parseUnits(entryPriceInput, 6);
    return parsed && parsed > 0n ? parsed : 1_000_000n;
  }, [entryPriceInput]);

  const pnl = useMemo(
    () =>
      computeVaultPnL(
        selectedVault,
        snapshot.settings.exitFeeBps,
        walletShares,
        parsedEntryScaled,
      ),
    [selectedVault, snapshot.settings.exitFeeBps, walletShares, parsedEntryScaled],
  );

  const adaScore = useMemo(
    () => computeVaultScore(snapshot.vaults.ada, snapshot),
    [snapshot],
  );
  const lpScore = useMemo(
    () => computeVaultScore(snapshot.vaults.lp, snapshot),
    [snapshot],
  );
  const activeScore = d.id === "ada" ? adaScore : lpScore;

  const formatMetricValue = (amount: bigint) => {
    if (d.id === "ada") {
      return formatAdaOrUsd(amount, currency, priceFeed);
    }
    return `${formatUnits(amount, d.underlyingDecimals)} ${d.underlyingSymbol}`;
  };

  const handleCopyShareCard = async () => {
    try {
      await navigator.clipboard.writeText(
        formatShareablePnLText(selectedVault, activeScore, pnl),
      );
      setCopiedCard(true);
      setTimeout(() => setCopiedCard(false), 1600);
    } catch {
      // clipboard blocked
    }
  };

  const handleCreateAlert = (e: React.FormEvent) => {
    e.preventDefault();
    setAlertFormError(null);
    setAlertSavedMsg(null);
    if (alertKind === "share_price_gte") {
      const scaled = parseUnits(alertTargetInput, 6);
      if (!scaled || scaled <= 0n) {
        setAlertFormError("Enter a valid positive share rate (up to 6 decimals).");
        return;
      }
      onAddAlertRule({
        vaultId: alertVaultId,
        kind: "share_price_gte",
        targetScaled: scaled.toString(),
        enabled: true,
      });
      setAlertSavedMsg("✓ Alert rule saved");
      setTimeout(() => setAlertSavedMsg(null), 1800);
    } else {
      onAddAlertRule({
        vaultId: alertVaultId,
        kind: "new_harvest",
        enabled: true,
      });
      setAlertSavedMsg("✓ Alert rule saved");
      setTimeout(() => setAlertSavedMsg(null), 1800);
    }
  };

  const notifStatus =
    typeof Notification === "undefined" ? "unsupported" : Notification.permission;

  return (
    <section className="card analytics-section" aria-labelledby="analytics-heading">
      <div className="analytics-header">
        <div>
          <h2 id="analytics-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
            On-Chain Vault Analytics
          </h2>
          <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--ink-subtle)" }}>
            Computed live from Preprod UTxO datums — zero simulated metrics.
          </p>
        </div>

        <div className="tabs analytics-tabs" role="tablist" aria-label="Analytics views">
          {(
            [
              { id: "pnl", label: "P&L & Share Card" },
              { id: "score", label: "Vault Score (5-Metric)" },
              { id: "alerts", label: `Alerts (${alertRules.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`tab-btn ${tab === t.id ? "tab-btn-active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === "pnl" && (
        <div className="analytics-grid">
          <div>
            <h3 className="subhead">
              {d.ticker} Protocol Performance ({d.name})
            </h3>
            <div className="preview-box tabular">
              <div className="preview-row">
                <span>Share rate gain vs 1.000000 par</span>
                <strong style={{ color: "var(--green)" }}>
                  {Number(pnl.shareGainBps) >= 0 ? "+" : ""}
                  {(Number(pnl.shareGainBps) / 100).toFixed(2)}%
                </strong>
              </div>
              <div className="preview-row">
                <span>Gross yield harvested</span>
                <span>{formatMetricValue(pnl.grossYieldHarvested)}</span>
              </div>
              <div className="preview-row">
                <span>Net yield compounded to {d.ticker} holders</span>
                <strong>{formatMetricValue(pnl.netYieldToHolders)}</strong>
              </div>
              <div className="preview-row">
                <span>Protocol fees collected (paid + accrued)</span>
                <span>{formatMetricValue(pnl.protocolFeesCollected)}</span>
              </div>
            </div>

            <h3 className="subhead" style={{ marginTop: 14 }}>
              Your Connected Wallet Position ({d.ticker})
            </h3>
            {!walletConnected ? (
              <div className="note-box" style={{ marginBottom: 0 }}>
                Connect a Preprod wallet in the header to calculate live unrealized P&amp;L for your{" "}
                <span className="mono">{d.ticker}</span> balance.
              </div>
            ) : walletShares === 0n ? (
              <div className="note-box" style={{ marginBottom: 0 }}>
                Your connected wallet currently holds <strong className="mono">0 {d.ticker}</strong>.
                Deposit {d.underlyingSymbol} above to mint liquid shares and track live P&amp;L.
              </div>
            ) : (
              <div>
                <div className="field" style={{ marginBottom: 10 }}>
                  <div className="field-head">
                    <label htmlFor={entryInputId}>
                      Entry Share Rate ({d.underlyingSymbol} per {d.ticker})
                    </label>
                  </div>
                  <input
                    id={entryInputId}
                    className="input mono tabular"
                    type="text"
                    inputMode="decimal"
                    spellCheck={false}
                    autoComplete="off"
                    value={entryPriceInput}
                    onChange={(e) => setEntryPriceInput(e.target.value)}
                  />
                </div>

                <div className="preview-box tabular" style={{ marginBottom: 0 }}>
                  <div className="preview-row">
                    <span>Shares held</span>
                    <strong>
                      {formatUnits(walletShares, d.shareDecimals)} {d.ticker}
                    </strong>
                  </div>
                  <div className="preview-row">
                    <span>Entry cost basis</span>
                    <span>{formatMetricValue(pnl.positionCostAtEntry)}</span>
                  </div>
                  <div className="preview-row">
                    <span>Net redeemable value (after exit fee)</span>
                    <strong>{formatMetricValue(pnl.positionNet)}</strong>
                  </div>
                  <div className="preview-row">
                    <span>Unrealized net P&amp;L</span>
                    <strong
                      style={{
                        color: pnl.positionGain >= 0n ? "var(--green)" : "var(--red)",
                      }}
                    >
                      {pnl.positionGain >= 0n ? "+" : ""}
                      {formatMetricValue(pnl.positionGain)}
                    </strong>
                  </div>
                </div>
              </div>
            )}
            {d.id === "lp" && currency === "USD" && (
              <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--ink-subtle)" }}>
                Note: LP token USD valuation requires live DEX pool reserves; {d.ticker} metrics stay
                denominated honestly in {d.underlyingSymbol}.
              </p>
            )}
          </div>

          <div>
            <h3 className="subhead">Shareable Vault Snapshot</h3>
            <div className="share-card tabular">
              <div className="share-card-top">
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>
                    Latte · {d.ticker}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>{d.name}</div>
                </div>
                <span className="pill pill-live">
                  Score {activeScore.total}/100 ({activeScore.grade})
                </span>
              </div>

              <div className="share-card-rate">
                1 {d.ticker} = {formatSharePrice(selectedVault.sharePriceScaled)} {d.underlyingSymbol}
              </div>

              <div className="share-card-meta">
                <div>
                  <div className="metric-k">TVL</div>
                  <div className="metric-v">
                    {formatMetricValue(selectedVault.datum.accountedAssets)}
                  </div>
                </div>
                <div>
                  <div className="metric-k">Cumulative Gain</div>
                  <div className="metric-v" style={{ color: "var(--green)" }}>
                    +{((Number(pnl.shareGainBps) / 100)).toFixed(2)}%
                  </div>
                </div>
                <div>
                  <div className="metric-k">Preprod Script</div>
                  <div className="metric-v mono" style={{ fontSize: 12 }}>
                    <a
                      href={cardanoscanAddress(d.scriptAddress)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {shortHash(d.scriptAddress, 10, 6)} ↗
                    </a>
                  </div>
                </div>
              </div>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              style={{ width: "100%", marginTop: 10 }}
              onClick={() => void handleCopyShareCard()}
            >
              {copiedCard ? "✓ Copied Shareable Summary" : "Copy Shareable Summary"}
            </button>
          </div>
        </div>
      )}

      {tab === "score" && (
        <div className="analytics-grid">
          {[
            { vault: snapshot.vaults.ada, score: adaScore },
            { vault: snapshot.vaults.lp, score: lpScore },
          ].map(({ vault, score }) => (
            <div key={vault.descriptor.id} className="card" style={{ padding: 14 }}>
              <div className="vault-top" style={{ marginBottom: 12 }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>
                    {vault.descriptor.name} ({vault.descriptor.ticker})
                  </div>
                  <div style={{ fontSize: 12, color: "var(--ink-subtle)" }}>
                    5 deterministic on-chain checks
                  </div>
                </div>
                <span className="pill pill-live tabular">
                  {score.total}/100 · {score.grade}
                </span>
              </div>

              <div className="score-list">
                {score.metrics.map((m) => (
                  <div key={m.label} className="score-item">
                    <div className="score-row tabular">
                      <span>{m.label}</span>
                      <strong>
                        {m.score}/{m.max}
                      </strong>
                    </div>
                    <div className="score-bar" aria-hidden="true">
                      <div
                        className="score-fill"
                        style={{ width: `${(m.score / m.max) * 100}%` }}
                      />
                    </div>
                    <div className="score-detail">{m.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "alerts" && (
        <div className="analytics-grid">
          <div>
            <div className="banner" style={{ marginBottom: 14 }}>
              <div>
                <strong>Browser Notifications:</strong>{" "}
                {notifStatus === "granted"
                  ? browserAlertsEnabled
                    ? "Enabled"
                    : "Paused by user"
                  : notifStatus === "denied"
                    ? "Blocked in browser settings"
                    : notifStatus === "unsupported"
                      ? "Not supported in this browser"
                      : "Permission not requested"}
              </div>
              {(notifStatus === "default" || notifStatus === "granted") && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void onToggleBrowserAlerts()}
                >
                  {browserAlertsEnabled && notifStatus === "granted"
                    ? "Disable Alerts"
                    : "Enable Browser Alerts"}
                </button>
              )}
            </div>

            <form onSubmit={handleCreateAlert}>
              <h3 className="subhead">Add On-Chain Watch Rule</h3>
              {alertFormError && (
                <div className="banner banner-error" role="alert">
                  {alertFormError}
                </div>
              )}
              {alertSavedMsg && (
                <div className="banner banner-success" role="status">
                  {alertSavedMsg}
                </div>
              )}

              <div className="field">
                <div className="field-head">
                  <label htmlFor={alertVaultSelectId}>Vault</label>
                </div>
                <select
                  id={alertVaultSelectId}
                  className="input"
                  value={alertVaultId}
                  onChange={(e) => setAlertVaultId(e.target.value as "ada" | "lp")}
                >
                  <option value="ada">Staked ADA Liquid Vault (lADA)</option>
                  <option value="lp">MIN/ADA-USDC Liquid LP Vault (lLP)</option>
                </select>
              </div>

              <div className="field">
                <div className="field-head">
                  <label htmlFor={alertKindSelectId}>Trigger Condition</label>
                </div>
                <select
                  id={alertKindSelectId}
                  className="input"
                  value={alertKind}
                  onChange={(e) => setAlertKind(e.target.value as VaultAlertRule["kind"])}
                >
                  <option value="share_price_gte">Share rate reaches target (≥)</option>
                  <option value="new_harvest">New Harvest compounded on-chain</option>
                </select>
              </div>

              {alertKind === "share_price_gte" && (
                <div className="field">
                  <div className="field-head">
                    <label htmlFor={alertTargetId}>Target Share Rate</label>
                  </div>
                  <input
                    id={alertTargetId}
                    className="input mono tabular"
                    type="text"
                    inputMode="decimal"
                    spellCheck={false}
                    autoComplete="off"
                    value={alertTargetInput}
                    onChange={(e) => setAlertTargetInput(e.target.value)}
                    required
                  />
                </div>
              )}

              <button type="submit" className="btn btn-primary" style={{ width: "100%" }}>
                Save Alert Rule
              </button>
            </form>
          </div>

          <div>
            <h3 className="subhead">Active Rules ({alertRules.length})</h3>
            {alertRules.length === 0 ? (
              <div className="note-box">
                No alert rules configured yet. Add a target share rate or harvest watcher on the
                left; rules are evaluated every time chain state refreshes.
              </div>
            ) : (
              <div className="alert-list">
                {alertRules.map((rule) => (
                  <div key={rule.id} className="alert-row">
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {rule.vaultId === "ada" ? "lADA" : "lLP"} ·{" "}
                        {rule.kind === "new_harvest"
                          ? "On new Harvest"
                          : `Share rate ≥ ${formatSharePrice(BigInt(rule.targetScaled ?? "1000000"))}`}
                      </div>
                      <div style={{ fontSize: 12, color: "var(--ink-subtle)" }}>
                        {rule.enabled ? "Watching on refresh" : "Paused"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onToggleAlertRule(rule.id)}
                      >
                        {rule.enabled ? "Pause" : "Resume"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onDeleteAlertRule(rule.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <h3 className="subhead" style={{ marginTop: 14 }}>
              Triggered This Session ({triggeredAlerts.length})
            </h3>
            {triggeredAlerts.length === 0 ? (
              <div className="note-box" style={{ marginBottom: 0 }}>
                No alerts triggered yet in this session.
              </div>
            ) : (
              <div className="alert-list">
                {triggeredAlerts.map((a) => (
                  <div key={a.id} className="banner banner-success" style={{ marginBottom: 0 }}>
                    <span>{a.message}</span>
                    <span className="mono" style={{ fontSize: 11 }}>
                      {a.timestamp}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

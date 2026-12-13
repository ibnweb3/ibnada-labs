import { useId, useMemo, useState } from "react";

import { computeVaultPnL } from "../lib/analytics.js";
import { cardanoscanAddress, cardanoscanTx, PREPROD_DEPLOYMENT } from "../lib/deployments.js";
import { formatBps, formatSharePrice, formatUnits, parseUnits, shortHash } from "../lib/format.js";
import type { LiveVaultState, ProtocolSnapshot } from "../lib/provider.js";

type AnalyticsTab = "position" | "protocol";

type Props = {
  snapshot: ProtocolSnapshot;
  selectedVault: LiveVaultState;
  walletBalances: Record<string, bigint>;
  walletConnected: boolean;
};

export function AnalyticsPanel({
  snapshot,
  selectedVault,
  walletBalances,
  walletConnected,
}: Props) {
  const [tab, setTab] = useState<AnalyticsTab>("position");
  const [entryPriceInput, setEntryPriceInput] = useState("1.000000");

  const entryInputId = useId();

  const d = selectedVault.descriptor;
  const unitLabel = d.id === "ada" ? "ADA" : d.underlyingSymbol;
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

  const formatMetricValue = (amount: bigint) =>
    `${formatUnits(amount, d.underlyingDecimals)} ${unitLabel}`;

  return (
    <section className="card analytics-section" aria-labelledby="analytics-heading">
      <div className="analytics-header">
        <div>
          <h2 id="analytics-heading" style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
            On-Chain Position &amp; Protocol State
          </h2>
          <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--ink-subtle)" }}>
            Read directly from Cardano Preprod UTxO datums.
          </p>
        </div>

        <div className="tabs tabs-2 analytics-tabs" role="tablist" aria-label="State views">
          {(
            [
              { id: "position", label: "Vault & Position" },
              { id: "protocol", label: "Settings & Treasury" },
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

      {tab === "position" && (
        <div className="analytics-grid">
          <div>
            <h3 className="subhead">
              {d.ticker} On-Chain Accounting ({d.name})
            </h3>
            <div className="preview-box tabular" style={{ marginBottom: 0 }}>
              <div className="preview-row">
                <span>Current share rate</span>
                <strong>
                  1 {d.ticker} = {formatSharePrice(selectedVault.sharePriceScaled)} {unitLabel}
                </strong>
              </div>
              <div className="preview-row">
                <span>Share rate vs 1.000000 par</span>
                <strong style={{ color: Number(pnl.shareGainBps) >= 0 ? "var(--green)" : "var(--red)" }}>
                  {Number(pnl.shareGainBps) >= 0 ? "+" : ""}
                  {(Number(pnl.shareGainBps) / 100).toFixed(2)}%
                </strong>
              </div>
              <div className="preview-row">
                <span>Gross yield harvested</span>
                <span>{formatMetricValue(pnl.grossYieldHarvested)}</span>
              </div>
              <div className="preview-row">
                <span>Protocol fees (perf + exit)</span>
                <span>{formatMetricValue(pnl.totalProtocolFees)}</span>
              </div>
              <div className="preview-row">
                <span>Fees swept / pending</span>
                <span>
                  {formatMetricValue(pnl.feesPaid)} / {formatUnits(pnl.feesAccrued, d.underlyingDecimals)} {unitLabel}
                </span>
              </div>
              <div className="preview-row">
                <span>Vault UTxO ADA reserve</span>
                <span>{formatUnits(selectedVault.utxoLovelace, 6, 2)} ADA</span>
              </div>
            </div>
          </div>

          <div>
            <h3 className="subhead">
              Your Connected Wallet Position ({d.ticker})
            </h3>
            {!walletConnected ? (
              <div className="note-box" style={{ marginBottom: 0 }}>
                Connect a Preprod wallet in the header to view your{" "}
                <span className="mono">{d.ticker}</span> shares and live redemption value.
              </div>
            ) : walletShares === 0n ? (
              <div className="note-box" style={{ marginBottom: 0 }}>
                Your connected wallet holds <strong className="mono">0 {d.ticker}</strong>.
                Deposit {unitLabel} in the card above to mint liquid shares.
              </div>
            ) : (
              <div>
                <div className="preview-box tabular" style={{ marginBottom: 10 }}>
                  <div className="preview-row">
                    <span>Shares held</span>
                    <strong>
                      {formatUnits(walletShares, d.shareDecimals)} {d.ticker}
                    </strong>
                  </div>
                  <div className="preview-row">
                    <span>Gross redeemable value</span>
                    <span>{formatMetricValue(pnl.positionGross)}</span>
                  </div>
                  <div className="preview-row">
                    <span>Exit fee ({formatBps(snapshot.settings.exitFeeBps)})</span>
                    <span>-{formatMetricValue(pnl.positionExitFee)}</span>
                  </div>
                  <div className="preview-row">
                    <span>Net redeemable value</span>
                    <strong>{formatMetricValue(pnl.positionNet)}</strong>
                  </div>
                </div>

                <div className="field" style={{ marginBottom: 6 }}>
                  <div className="field-head">
                    <label htmlFor={entryInputId}>
                      Estimate P&amp;L from entry rate ({unitLabel} per {d.ticker})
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
                    <span>Local cost basis at {formatSharePrice(parsedEntryScaled)}</span>
                    <span>{formatMetricValue(pnl.positionCostAtEntry)}</span>
                  </div>
                  <div className="preview-row">
                    <span>Estimated net P&amp;L</span>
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
          </div>
        </div>
      )}

      {tab === "protocol" && (
        <div className="analytics-grid">
          <div>
            <h3 className="subhead">Live ContractsLibrary Settings</h3>
            <div className="preview-box tabular" style={{ marginBottom: 0 }}>
              <div className="preview-row">
                <span>Performance fee (on harvest)</span>
                <strong>{formatBps(snapshot.settings.perfFeeBps)}</strong>
              </div>
              <div className="preview-row">
                <span>Exit fee (on redeem)</span>
                <strong>{formatBps(snapshot.settings.exitFeeBps)}</strong>
              </div>
              <div className="preview-row">
                <span>New deposits</span>
                <strong style={{ color: snapshot.settings.paused ? "var(--red)" : "var(--green)" }}>
                  {snapshot.settings.paused ? "Paused" : "Open"}
                </strong>
              </div>
              <div className="preview-row">
                <span>Withdrawals</span>
                <strong style={{ color: "var(--green)" }}>Always open</strong>
              </div>
              <div className="preview-row">
                <span>Treasury payout address</span>
                <a
                  className="mono"
                  href={cardanoscanAddress(snapshot.settings.treasury)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {shortHash(snapshot.settings.treasury, 10, 6)} ↗
                </a>
              </div>
              <div className="preview-row">
                <span>Settings UTxO</span>
                <a
                  className="mono"
                  href={cardanoscanTx(snapshot.settingsUtxo.input.txHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {shortHash(snapshot.settingsUtxo.input.txHash, 8, 6)}#
                  {snapshot.settingsUtxo.input.outputIndex} ↗
                </a>
              </div>
            </div>
          </div>

          <div>
            <h3 className="subhead">Smart Wallet Reserve &amp; Validator</h3>
            <div className="preview-box tabular" style={{ marginBottom: 10 }}>
              <div className="preview-row">
                <span>Smart Wallet treasury</span>
                <a
                  className="mono"
                  href={cardanoscanAddress(PREPROD_DEPLOYMENT.smartWalletTreasury.address)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {shortHash(PREPROD_DEPLOYMENT.smartWalletTreasury.address, 10, 6)} ↗
                </a>
              </div>
              <div className="preview-row">
                <span>Smart Wallet balance</span>
                <strong>
                  {formatUnits(snapshot.smartWalletLovelace, 6, 2)} ADA ({snapshot.smartWalletUtxos} UTxO
                  {snapshot.smartWalletUtxos === 1 ? "" : "s"})
                </strong>
              </div>
              <div className="preview-row">
                <span>Validator</span>
                <span className="mono">{PREPROD_DEPLOYMENT.validator}</span>
              </div>
              <div className="preview-row">
                <span>{d.ticker} strategist</span>
                <span className="mono">{shortHash(selectedVault.datum.strategist.hash, 10, 6)}</span>
              </div>
            </div>
            <div className="note-box" style={{ marginBottom: 0 }}>
              The ADA vault script address carries a stake credential kept unchanged on every spend;
              staking delegation is not active on this Preprod deployment, so yield shown comes from
              strategist test harvests.
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

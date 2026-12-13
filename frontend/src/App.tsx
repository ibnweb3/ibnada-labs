import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserWallet, deserializeAddress } from "@meshsdk/core";

import { ActivityTable } from "./components/ActivityTable.js";
import { AnalyticsPanel } from "./components/AnalyticsPanel.js";
import { Header } from "./components/Header.js";
import { type SessionTx, VaultActions } from "./components/VaultActions.js";
import { VaultList } from "./components/VaultList.js";
import {
  evaluateAlerts,
  loadAlertRules,
  saveAlertRules,
  type TriggeredAlert,
  type VaultAlertRule,
} from "./lib/analytics.js";
import { cardanoscanAddress, PREPROD_DEPLOYMENT } from "./lib/deployments.js";
import { formatBps, formatSharePrice, formatUnits, shortHash } from "./lib/format.js";
import {
  type CurrencyMode,
  fetchAdaUsdPrice,
  formatAdaOrUsd,
  type PriceFeed,
} from "./lib/price.js";
import {
  createChainProvider,
  fetchProtocolSnapshot,
  loadProviderSettings,
  type ProtocolSnapshot,
  type ProviderSettings,
  saveProviderSettings,
} from "./lib/provider.js";

export function App() {
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>(() =>
    loadProviderSettings(),
  );
  const provider = useMemo(() => {
    try {
      return { instance: createChainProvider(providerSettings), error: null as string | null };
    } catch (err) {
      return {
        instance: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [providerSettings]);

  const [snapshot, setSnapshot] = useState<ProtocolSnapshot | null>(null);
  const prevSnapshotRef = useRef<ProtocolSnapshot | null>(null);
  const [currency, setCurrency] = useState<CurrencyMode>("ADA");
  const [priceFeed, setPriceFeed] = useState<PriceFeed | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [selectedVaultId, setSelectedVaultId] = useState<"ada" | "lp">("ada");
  const [sessionTxs, setSessionTxs] = useState<SessionTx[]>([]);

  const [alertRules, setAlertRules] = useState<VaultAlertRule[]>(() => loadAlertRules());
  const alertRulesRef = useRef(alertRules);
  alertRulesRef.current = alertRules;

  const [triggeredAlerts, setTriggeredAlerts] = useState<TriggeredAlert[]>([]);
  const [browserAlertsEnabled, setBrowserAlertsEnabled] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const browserAlertsRef = useRef(browserAlertsEnabled);
  browserAlertsRef.current = browserAlertsEnabled;

  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletPkh, setWalletPkh] = useState<string | null>(null);
  const [walletBalances, setWalletBalances] = useState<Record<string, bigint>>({});

  const refreshChain = useCallback(async () => {
    if (!provider.instance) {
      setFetchError(provider.error);
      return;
    }
    setLoading(true);
    setFetchError(null);
    void fetchAdaUsdPrice().then((p) => {
      if (p) setPriceFeed(p);
    });
    try {
      const next = await fetchProtocolSnapshot(provider.instance);
      const fired = evaluateAlerts(
        alertRulesRef.current,
        prevSnapshotRef.current,
        next,
      );
      if (fired.length > 0) {
        setTriggeredAlerts((prev) => [...fired, ...prev]);
        if (
          browserAlertsRef.current &&
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          for (const item of fired) {
            new Notification("Latte Preprod Alert", { body: item.message });
          }
        }
      }
      prevSnapshotRef.current = next;
      setSnapshot(next);
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [provider]);

  const refreshWalletBalances = useCallback(async (w: BrowserWallet) => {
    const assets = await w.getBalance();
    const map: Record<string, bigint> = {};
    for (const a of assets) {
      map[a.unit] = (map[a.unit] ?? 0n) + BigInt(a.quantity);
    }
    setWalletBalances(map);
  }, []);

  useEffect(() => {
    void refreshChain();
  }, [refreshChain]);

  const handleUpdateProvider = (next: ProviderSettings) => {
    saveProviderSettings(next);
    setProviderSettings(next);
  };

  const handleConnectWallet = async (walletId: string, name: string) => {
    const enabled = await BrowserWallet.enable(walletId);
    const networkId = await enabled.getNetworkId();
    if (networkId !== 0) {
      throw new Error("Please switch your wallet extension to Cardano Preprod (testnet).");
    }
    const addr = await enabled.getChangeAddress();
    const { pubKeyHash } = deserializeAddress(addr);
    setWallet(enabled);
    setWalletName(name);
    setWalletAddress(addr);
    setWalletPkh(pubKeyHash || null);
    await refreshWalletBalances(enabled);
  };

  const handleDisconnectWallet = () => {
    setWallet(null);
    setWalletName(null);
    setWalletAddress(null);
    setWalletPkh(null);
    setWalletBalances({});
  };

  const handleTxSubmitted = (entry: SessionTx) => {
    setSessionTxs((prev) => [entry, ...prev]);
    setTimeout(() => {
      void refreshChain();
      if (wallet) void refreshWalletBalances(wallet);
    }, 8_000);
  };

  const handleToggleBrowserAlerts = async () => {
    if (typeof Notification === "undefined") return;
    if (Notification.permission === "default") {
      const result = await Notification.requestPermission();
      setBrowserAlertsEnabled(result === "granted");
      return;
    }
    if (Notification.permission === "granted") {
      setBrowserAlertsEnabled((prev) => !prev);
    }
  };

  const handleAddAlertRule = (rule: Omit<VaultAlertRule, "id">) => {
    const nextRule: VaultAlertRule = {
      ...rule,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    };
    const updated = [nextRule, ...alertRules];
    setAlertRules(updated);
    saveAlertRules(updated);
    if (snapshot) {
      const immediate = evaluateAlerts([nextRule], null, snapshot);
      if (immediate.length > 0) {
        setTriggeredAlerts((prev) => [...immediate, ...prev]);
      }
    }
  };

  const handleToggleAlertRule = (id: string) => {
    const updated = alertRules.map((r) =>
      r.id === id ? { ...r, enabled: !r.enabled } : r,
    );
    setAlertRules(updated);
    saveAlertRules(updated);
  };

  const handleDeleteAlertRule = (id: string) => {
    const updated = alertRules.filter((r) => r.id !== id);
    setAlertRules(updated);
    saveAlertRules(updated);
  };

  const adaVault = snapshot?.vaults.ada ?? null;
  const lpVault = snapshot?.vaults.lp ?? null;
  const selectedVault = snapshot ? snapshot.vaults[selectedVaultId] : null;

  return (
    <div className="page">
      <Header
        paused={snapshot?.settings.paused ?? null}
        syncError={fetchError !== null}
        perfFeeBps={snapshot?.settings.perfFeeBps ?? null}
        exitFeeBps={snapshot?.settings.exitFeeBps ?? null}
        currency={currency}
        priceFeed={priceFeed}
        onCurrencyChange={setCurrency}
        providerSettings={providerSettings}
        onUpdateProvider={handleUpdateProvider}
        connectedAddress={walletAddress}
        connectedWalletName={walletName}
        walletAda={wallet ? (walletBalances.lovelace ?? 0n) : null}
        onConnectWallet={handleConnectWallet}
        onDisconnectWallet={handleDisconnectWallet}
      />

      <section className="hero">
        <div>
          <h1>Liquid Yield &amp; LP Vaults on Cardano</h1>
          <p>
            Deposit ADA or native DEX LP tokens to mint transferable share tokens (
            <span className="mono">lADA</span> / <span className="mono">lLP</span>) whose value
            compounds as yield is harvested, gated by{" "}
            <span className="mono">ContractsLibrary Settings</span> and a policy-bounded{" "}
            <span className="mono">Smart Wallet</span> treasury.
          </p>
        </div>
        <button type="button" className="btn" onClick={() => void refreshChain()} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh Chain State"}
        </button>
      </section>

      <section className="how-strip" aria-label="How Latte works">
        <div className="how-step">
          <span className="how-num tabular">1</span>
          <div>
            <strong>Deposit ADA or LP</strong>
            <span>Assets lock in a staked eUTxO vault with anti-inflation share accounting.</span>
          </div>
        </div>
        <div className="how-step">
          <span className="how-num tabular">2</span>
          <div>
            <strong>Hold Liquid Shares</strong>
            <span>Receive transferable lADA or lLP tokens that stay spendable anywhere.</span>
          </div>
        </div>
        <div className="how-step">
          <span className="how-num tabular">3</span>
          <div>
            <strong>Compound &amp; Withdraw</strong>
            <span>Harvested yield lifts the share rate; withdrawals remain open even if paused.</span>
          </div>
        </div>
      </section>

      {fetchError && (
        <div className="banner banner-error" role="alert">
          <span>
            Preprod RPC error: {fetchError}. Switch provider or supply a Demeter/Blockfrost key via
            the Provider button.
          </span>
          <button type="button" className="btn btn-sm" onClick={() => void refreshChain()}>
            Retry
          </button>
        </div>
      )}

      {triggeredAlerts.length > 0 && (
        <div className="banner banner-success" role="status">
          <span>
            <strong>Alert:</strong> {triggeredAlerts[0]!.message}
          </span>
          <span className="mono" style={{ fontSize: 12 }}>
            {triggeredAlerts[0]!.timestamp}
          </span>
        </div>
      )}

      <section className="kpi-grid tabular" aria-label="Protocol summary">
        <div className="card">
          <div className="kpi-label">lADA Vault TVL</div>
          <div className="kpi-value">
            {adaVault ? formatAdaOrUsd(adaVault.datum.accountedAssets, currency, priceFeed) : "—"}
          </div>
          <div className="kpi-sub">
            {adaVault
              ? `1 lADA = ${formatSharePrice(adaVault.sharePriceScaled)} ADA`
              : fetchError
                ? "Unavailable"
                : "Reading preprod…"}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">lLP Vault TVL</div>
          <div className="kpi-value">
            {lpVault ? `${formatUnits(lpVault.datum.accountedAssets, 0)} LP` : "—"}
          </div>
          <div className="kpi-sub">
            {lpVault
              ? `1 lLP = ${formatSharePrice(lpVault.sharePriceScaled)} LP`
              : fetchError
                ? "Unavailable"
                : "Reading preprod…"}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Protocol Fee Schedule</div>
          <div className="kpi-value">
            {snapshot
              ? `${formatBps(snapshot.settings.perfFeeBps)} perf / ${formatBps(snapshot.settings.exitFeeBps)} exit`
              : "—"}
          </div>
          <div className="kpi-sub">
            {snapshot ? (
              <>
                Treasury:{" "}
                <a href={cardanoscanAddress(snapshot.settings.treasury)} target="_blank" rel="noreferrer" className="mono">
                  {shortHash(snapshot.settings.treasury, 8, 5)} ↗
                </a>
              </>
            ) : (
              "ContractsLibrary Settings"
            )}
          </div>
        </div>

        <div className="card">
          <div className="kpi-label">Smart Wallet Reserve</div>
          <div className="kpi-value">
            {snapshot ? formatAdaOrUsd(snapshot.smartWalletLovelace, currency, priceFeed) : "—"}
          </div>
          <div className="kpi-sub">
            <a
              href={cardanoscanAddress(PREPROD_DEPLOYMENT.smartWalletTreasury.address)}
              target="_blank"
              rel="noreferrer"
            >
              SpendingLimit + FeeCap ↗
            </a>
          </div>
        </div>
      </section>

      {snapshot && selectedVault && provider.instance ? (
        <>
          <section className="workspace">
            <VaultList
              vaults={[snapshot.vaults.ada, snapshot.vaults.lp]}
              snapshot={snapshot}
              currency={currency}
              priceFeed={priceFeed}
              selectedId={selectedVaultId}
              onSelect={setSelectedVaultId}
            />
            <VaultActions
              vault={selectedVault}
              provider={provider.instance}
              snapshotPaused={snapshot.settings.paused}
              perfFeeBps={snapshot.settings.perfFeeBps}
              exitFeeBps={snapshot.settings.exitFeeBps}
              treasuryAddress={snapshot.settings.treasury}
              settingsUtxo={snapshot.settingsUtxo}
              wallet={wallet}
              walletPkh={walletPkh}
              walletBalances={walletBalances}
              onTxSubmitted={handleTxSubmitted}
            />
          </section>

          <AnalyticsPanel
            snapshot={snapshot}
            selectedVault={selectedVault}
            currency={currency}
            priceFeed={priceFeed}
            walletBalances={walletBalances}
            walletConnected={wallet !== null}
            alertRules={alertRules}
            triggeredAlerts={triggeredAlerts}
            browserAlertsEnabled={browserAlertsEnabled}
            onToggleBrowserAlerts={handleToggleBrowserAlerts}
            onAddAlertRule={handleAddAlertRule}
            onToggleAlertRule={handleToggleAlertRule}
            onDeleteAlertRule={handleDeleteAlertRule}
          />
        </>
      ) : (
        <section className="card" style={{ marginBottom: 26 }}>
          <p style={{ margin: 0, color: "var(--ink-muted)" }}>
            {loading
              ? "Loading live UTxO state for VaultProtocolSettings, lADA, and lLP from Cardano Preprod…"
              : "Live preprod vault state could not be loaded yet. Click Retry above or configure a Preprod API key."}
          </p>
        </section>
      )}

      <ActivityTable sessionTxs={sessionTxs} />
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserWallet, deserializeAddress } from "@meshsdk/core";

import { ActivityTable } from "./components/ActivityTable.js";
import { AnalyticsPanel } from "./components/AnalyticsPanel.js";
import { Header } from "./components/Header.js";
import { Features, Footer, Hero, Replay } from "./components/Landing.js";
import { SimpleVault } from "./components/SimpleVault.js";
import { type SessionTx, VaultActions } from "./components/VaultActions.js";
import { VaultList } from "./components/VaultList.js";
import {
  evaluateAlerts,
  loadAlertRules,
  saveAlertRules,
  type TriggeredAlert,
  type VaultAlertRule,
} from "./lib/analytics.js";
import {
  type CurrencyMode,
  fetchAdaUsdPrice,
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

  const [view, setView] = useState<"home" | "app">(() =>
    window.location.hash === "#app" ? "app" : "home",
  );
  useEffect(() => {
    const onHash = () => {
      setView(window.location.hash === "#app" ? "app" : "home");
      window.scrollTo({ top: 0 });
    };
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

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

  const selectedVault = snapshot ? snapshot.vaults[selectedVaultId] : null;

  return (
    <div className="page" id="top">
      <Header
        view={view}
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

      {view === "home" ? (
        <>
          <Hero snapshot={snapshot} />
          <Replay />
          <Features />
        </>
      ) : (
        <>
          {fetchError && (
            <div className="banner banner-error" role="alert">
              <span>Could not read the vaults from Cardano right now.</span>
              <button type="button" className="btn btn-sm" onClick={() => void refreshChain()}>
                Try again
              </button>
            </div>
          )}

          {snapshot && selectedVault && provider.instance ? (
            <>
              <section className="sv-wrap">
                <SimpleVault
                  vaults={[snapshot.vaults.ada, snapshot.vaults.lp]}
                  selectedId={selectedVaultId}
                  onSelect={setSelectedVaultId}
                  provider={provider.instance}
                  paused={snapshot.settings.paused}
                  exitFeeBps={snapshot.settings.exitFeeBps}
                  settingsUtxo={snapshot.settingsUtxo}
                  wallet={wallet}
                  walletBalances={walletBalances}
                  onConnectWallet={handleConnectWallet}
                  onTxSubmitted={handleTxSubmitted}
                />
              </section>

              <div className="sv-more">
                <details className="more">
                  <summary>Vault details</summary>
                  <VaultList
                    vaults={[snapshot.vaults.ada, snapshot.vaults.lp]}
                    snapshot={snapshot}
                    currency={currency}
                    priceFeed={priceFeed}
                    selectedId={selectedVaultId}
                    onSelect={setSelectedVaultId}
                  />
                </details>
                <details className="more">
                  <summary>Advanced: send shares, strategist harvest</summary>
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
                </details>
                <details className="more">
                  <summary>Analytics and alerts</summary>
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
                </details>
                <details className="more" id="proof">
                  <summary>Every transaction on chain</summary>
                  <ActivityTable sessionTxs={sessionTxs} />
                </details>
              </div>
            </>
          ) : (
            <section className="sv-wrap">
              <div className="sv sv-loading">{loading || !fetchError ? "Loading the vaults…" : "Vaults could not load."}</div>
            </section>
          )}
        </>
      )}
      <Footer />
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserWallet, deserializeAddress } from "@meshsdk/core";

import { ActivityTable, HISTORICAL_PROOFS } from "./components/ActivityTable.js";
import { AnalyticsPanel } from "./components/AnalyticsPanel.js";
import { Header } from "./components/Header.js";
import { Features, Footer, Hero, Replay } from "./components/Landing.js";
import { SimpleVault } from "./components/SimpleVault.js";
import { type SessionTx, VaultActions } from "./components/VaultActions.js";
import { VaultList } from "./components/VaultList.js";
import { formatError } from "./lib/format.js";
import {
  createChainProvider,
  fetchProtocolSnapshot,
  loadProviderSettings,
  type ProtocolSnapshot,
  type ProviderSettings,
  saveProviderSettings,
} from "./lib/provider.js";

function viewFromHash(hash: string): "home" | "app" {
  return hash === "#app" ? "app" : "home";
}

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
        error: formatError(err, "rpc"),
      };
    }
  }, [providerSettings]);

  const [view, setView] = useState<"home" | "app">(() => viewFromHash(window.location.hash));
  const prevViewRef = useRef<"home" | "app">(view);

  useEffect(() => {
    const onHash = () => {
      const hash = window.location.hash;
      const next = viewFromHash(hash);
      const changedView = next !== prevViewRef.current;
      prevViewRef.current = next;
      setView(next);
      if (changedView || hash === "" || hash === "#" || hash === "#top") {
        window.scrollTo({ top: 0 });
      }
    };
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const [snapshot, setSnapshot] = useState<ProtocolSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [selectedVaultId, setSelectedVaultId] = useState<"ada" | "lp">("ada");
  const [sessionTxs, setSessionTxs] = useState<SessionTx[]>([]);

  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletPkh, setWalletPkh] = useState<string | null>(null);
  const [walletBalances, setWalletBalances] = useState<Record<string, bigint>>({});

  const fetchSeqRef = useRef(0);
  const walletRef = useRef<BrowserWallet | null>(null);
  walletRef.current = wallet;
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id);
      timersRef.current = [];
    };
  }, []);

  const refreshWalletBalances = useCallback(async (w: BrowserWallet) => {
    try {
      const assets = await w.getBalance();
      const map: Record<string, bigint> = {};
      for (const a of assets) {
        map[a.unit] = (map[a.unit] ?? 0n) + BigInt(a.quantity);
      }
      setWalletBalances(map);
    } catch {
      // keep last known wallet balances on transient wallet RPC hiccup
    }
  }, []);

  const refreshChain = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    if (!provider.instance) {
      setFetchError(provider.error);
      return;
    }
    setLoading(true);
    setFetchError(null);
    try {
      const next = await fetchProtocolSnapshot(provider.instance);
      if (seq !== fetchSeqRef.current) return;
      setSnapshot(next);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setFetchError(formatError(err, "rpc"));
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    void refreshChain();
  }, [refreshChain]);

  const handleRefreshAll = useCallback(() => {
    void refreshChain();
    if (walletRef.current) void refreshWalletBalances(walletRef.current);
  }, [refreshChain, refreshWalletBalances]);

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
    for (const delay of [10_000, 25_000, 45_000]) {
      const timer = window.setTimeout(() => {
        void refreshChain();
        if (walletRef.current) void refreshWalletBalances(walletRef.current);
      }, delay);
      timersRef.current.push(timer);
    }
  };

  const selectedVault = snapshot ? snapshot.vaults[selectedVaultId] : null;
  const totalProofCount = HISTORICAL_PROOFS.length + sessionTxs.length;

  return (
    <div className="page" id="top">
      <Header
        view={view}
        paused={snapshot?.settings.paused ?? null}
        syncError={fetchError !== null}
        loading={loading}
        providerSettings={providerSettings}
        onUpdateProvider={handleUpdateProvider}
        onRefresh={handleRefreshAll}
        connectedAddress={walletAddress}
        connectedWalletName={walletName}
        walletAda={wallet ? (walletBalances.lovelace ?? 0n) : null}
        onConnectWallet={handleConnectWallet}
        onDisconnectWallet={handleDisconnectWallet}
      />

      {view === "home" ? (
        <>
          <Hero
            snapshot={snapshot}
            loading={loading}
            fetchError={fetchError}
            onRetry={() => void refreshChain()}
          />
          <Replay />
          <Features />
        </>
      ) : (
        <>
          {fetchError && snapshot && (
            <div className="banner banner-error" role="alert">
              <span>Could not refresh vaults: {fetchError}</span>
              <button type="button" className="btn btn-sm" onClick={handleRefreshAll}>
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
                  loading={loading}
                  lastSyncedAt={snapshot.fetchedAt}
                  onRefresh={handleRefreshAll}
                  onConnectWallet={handleConnectWallet}
                  onTxSubmitted={handleTxSubmitted}
                />
              </section>

              <div className="sv-more">
                <details className="more">
                  <summary>Vault details</summary>
                  <VaultList
                    vaults={[snapshot.vaults.ada, snapshot.vaults.lp]}
                    selectedId={selectedVaultId}
                    onSelect={setSelectedVaultId}
                  />
                </details>
                <details className="more">
                  <summary>Advanced: send shares, strategist harvest &amp; fees</summary>
                  <VaultActions
                    vault={selectedVault}
                    provider={provider.instance}
                    perfFeeBps={snapshot.settings.perfFeeBps}
                    treasuryAddress={snapshot.settings.treasury}
                    settingsUtxo={snapshot.settingsUtxo}
                    wallet={wallet}
                    walletPkh={walletPkh}
                    walletBalances={walletBalances}
                    onTxSubmitted={handleTxSubmitted}
                  />
                </details>
                <details className="more">
                  <summary>Position &amp; protocol state</summary>
                  <AnalyticsPanel
                    snapshot={snapshot}
                    selectedVault={selectedVault}
                    walletBalances={walletBalances}
                    walletConnected={wallet !== null}
                  />
                </details>
                <details className="more" id="proof">
                  <summary>Every transaction on chain ({totalProofCount} verified)</summary>
                  <ActivityTable sessionTxs={sessionTxs} />
                </details>
              </div>
            </>
          ) : (
            <section className="sv-wrap">
              <div className="sv sv-loading">
                {loading || !fetchError ? (
                  "Loading the vaults from Cardano Preprod…"
                ) : (
                  <div className="sv-err-box" role="alert">
                    <strong>Vaults could not load</strong>
                    <p>{fetchError}</p>
                    <p className="sv-err-tip">
                      You can retry or switch to Demeter / Blockfrost via the Preprod pill in the header.
                    </p>
                    <button
                      type="button"
                      className="btn btn-accent"
                      onClick={() => void refreshChain()}
                    >
                      Try again
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}
        </>
      )}
      <Footer />
    </div>
  );
}

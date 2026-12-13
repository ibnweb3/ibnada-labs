import { useEffect, useRef, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { cardanoscanAddress } from "../lib/deployments.js";
import { formatError, formatUnits, shortHash } from "../lib/format.js";
import type { ProviderKind, ProviderSettings } from "../lib/provider.js";

type WalletInfo = {
  id: string;
  name: string;
  icon?: string;
};

type Props = {
  view: "home" | "app";
  paused: boolean | null;
  syncError: boolean;
  loading: boolean;
  providerSettings: ProviderSettings;
  onUpdateProvider: (next: ProviderSettings) => void;
  onRefresh: () => void;
  connectedAddress: string | null;
  connectedWalletName: string | null;
  walletAda: bigint | null;
  onConnectWallet: (walletId: string, name: string) => Promise<void>;
  onDisconnectWallet: () => void;
};

export function Header({
  view,
  paused,
  syncError,
  loading,
  providerSettings,
  onUpdateProvider,
  onRefresh,
  connectedAddress,
  connectedWalletName,
  walletAda,
  onConnectWallet,
  onDisconnectWallet,
}: Props) {
  const [openMenu, setOpenMenu] = useState<"provider" | "wallet" | null>(null);
  const [availableWallets, setAvailableWallets] = useState<WalletInfo[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const [copyAddrError, setCopyAddrError] = useState(false);

  const [draftKind, setDraftKind] = useState<ProviderKind>(providerSettings.kind);
  const [draftKey, setDraftKey] = useState(providerSettings.apiKey);

  const controlsRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDraftKind(providerSettings.kind);
    setDraftKey(providerSettings.apiKey);
  }, [providerSettings]);

  useEffect(() => {
    setOpenMenu(null);
  }, [view]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const toggleWalletMenu = async () => {
    if (openMenu === "wallet") {
      setOpenMenu(null);
      return;
    }
    setWalletError(null);
    setOpenMenu("wallet");
    if (!connectedAddress) {
      try {
        const wallets = await BrowserWallet.getAvailableWallets();
        setAvailableWallets(
          wallets.map((w) => ({
            id: w.id,
            name: w.name,
            icon: w.icon,
          })),
        );
      } catch {
        setAvailableWallets([]);
      }
    }
  };

  const handleWalletSelect = async (w: WalletInfo) => {
    setConnecting(true);
    setWalletError(null);
    try {
      await onConnectWallet(w.id, w.name);
      setOpenMenu(null);
    } catch (err) {
      setWalletError(formatError(err, "connect"));
    } finally {
      setConnecting(false);
    }
  };

  const handleProviderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateProvider({ kind: draftKind, apiKey: draftKey.trim() });
    setOpenMenu(null);
  };

  const handleCopyAddress = async () => {
    if (!connectedAddress) return;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(connectedAddress);
      setCopyAddrError(false);
      setCopiedAddr(true);
      copyTimerRef.current = window.setTimeout(() => setCopiedAddr(false), 1600);
    } catch {
      setCopiedAddr(false);
      setCopyAddrError(true);
      copyTimerRef.current = window.setTimeout(() => setCopyAddrError(false), 1800);
    }
  };

  const statusTone = syncError ? "pill-paused" : paused ? "pill-warn" : "pill-live";
  const statusLabel = syncError
    ? "Preprod · Offline"
    : paused
      ? "Preprod · Paused"
      : "Preprod";

  return (
    <header className={`header header-${view}`}>
      <div className="brand-row">
        <a className="brand-mark" href="#" aria-label="Latte home">
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="9" fill="#e7a36b" />
            <path d="M8 11h12v7a6 6 0 0 1-12 0v-7zm12 2h2a2.5 2.5 0 0 1 0 5h-2v-5z" fill="#1a1210" />
            <path d="M10 8h8v1.8h-8z" fill="#1a1210" />
          </svg>
          Latte
        </a>

        {view === "app" && (
          <a className="nav-back" href="#">
            ← Home
          </a>
        )}
      </div>

      {view === "home" ? (
        <a className="btn btn-accent" href="#app">
          Launch Latte
        </a>
      ) : (
        <div className="header-controls" id="header-controls" ref={controlsRef}>
          <div className="popover-anchor">
            <button
              type="button"
              className={`pill pill-btn ${statusTone}`}
              aria-expanded={openMenu === "provider"}
              aria-label={`Network status and RPC settings (${statusLabel}, ${providerSettings.kind})`}
              onMouseDown={(e) => {
                e.preventDefault();
                setOpenMenu(openMenu === "provider" ? null : "provider");
              }}
              onClick={(e) => {
                if (e.detail === 0) {
                  setOpenMenu(openMenu === "provider" ? null : "provider");
                }
              }}
            >
              <span className="pill-dot" aria-hidden="true" />
              <span>{statusLabel}</span>
            </button>

            {openMenu === "provider" && (
              <div className="popover" role="dialog" aria-label="Chain provider settings">
                <h3>Preprod RPC Provider</h3>
                <form onSubmit={handleProviderSubmit}>
                  <div className="field">
                    <div className="field-head">
                      <label htmlFor="provider-kind">RPC Backend</label>
                    </div>
                    <select
                      id="provider-kind"
                      className="input"
                      value={draftKind}
                      onChange={(e) => setDraftKind(e.target.value as ProviderKind)}
                    >
                      <option value="koios">Koios Preprod (public or key)</option>
                      <option value="demeter">Demeter Blockfrost (key required)</option>
                      <option value="blockfrost">Blockfrost Preprod (key required)</option>
                    </select>
                  </div>
                  <div className="field">
                    <div className="field-head">
                      <label htmlFor="provider-key">API Key / Project ID</label>
                    </div>
                    <input
                      id="provider-key"
                      className="input mono"
                      type="password"
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={draftKind === "koios" ? "Optional for Koios" : "Paste preprod key"}
                      value={draftKey}
                      onChange={(e) => setDraftKey(e.target.value)}
                      required={draftKind !== "koios"}
                    />
                  </div>
                  <div className="popover-actions">
                    <button type="submit" className="btn btn-primary" style={{ width: "100%" }}>
                      Apply Provider
                    </button>
                    <button
                      type="button"
                      className="btn"
                      style={{ width: "100%" }}
                      disabled={loading}
                      onClick={() => {
                        onRefresh();
                        setOpenMenu(null);
                      }}
                    >
                      {loading ? "Refreshing…" : "Refresh chain data"}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>

          <div className="popover-anchor">
            {connectedAddress ? (
              <button
                type="button"
                className="btn btn-primary tabular"
                aria-expanded={openMenu === "wallet"}
                onMouseDown={(e) => {
                  e.preventDefault();
                  void toggleWalletMenu();
                }}
                onClick={(e) => {
                  if (e.detail === 0) {
                    void toggleWalletMenu();
                  }
                }}
              >
                {connectedWalletName} · {shortHash(connectedAddress, 7, 4)} ·{" "}
                {walletAda !== null ? `${formatUnits(walletAda, 6, 2)} ADA` : "—"}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-accent"
                aria-expanded={openMenu === "wallet"}
                onMouseDown={(e) => {
                  e.preventDefault();
                  void toggleWalletMenu();
                }}
                onClick={(e) => {
                  if (e.detail === 0) {
                    void toggleWalletMenu();
                  }
                }}
              >
                Connect Wallet
              </button>
            )}

            {openMenu === "wallet" && (
              <div className="popover" role="dialog" aria-label="Wallet connection">
                {connectedAddress ? (
                  <div>
                    <h3>Connected ({connectedWalletName})</h3>
                    <p className="mono popover-addr">{connectedAddress}</p>
                    <div className="popover-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ width: "100%" }}
                        onClick={() => void handleCopyAddress()}
                      >
                        {copiedAddr ? "✓ Copied address" : copyAddrError ? "Copy failed" : "Copy address"}
                      </button>
                      <a
                        className="btn btn-sm"
                        style={{ width: "100%" }}
                        href={cardanoscanAddress(connectedAddress)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        View on Cardanoscan ↗
                      </a>
                      <button
                        type="button"
                        className="btn"
                        style={{ width: "100%" }}
                        onClick={() => {
                          onDisconnectWallet();
                          setOpenMenu(null);
                        }}
                      >
                        Disconnect Wallet
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <h3>Select Cardano Preprod Wallet</h3>
                    {walletError && (
                      <div className="banner banner-error" style={{ marginBottom: 10 }}>
                        <span>{walletError}</span>
                      </div>
                    )}
                    {availableWallets.length === 0 ? (
                      <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: 0 }}>
                        No CIP-30 wallet extension detected. Install{" "}
                        <a href="https://www.lace.io/" target="_blank" rel="noopener noreferrer">
                          Lace
                        </a>{" "}
                        or{" "}
                        <a href="https://eternl.io/" target="_blank" rel="noopener noreferrer">
                          Eternl
                        </a>
                        , switch it to Preprod, and get test ADA from the{" "}
                        <a
                          href="https://docs.cardano.org/cardano-testnets/tools/faucet"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Cardano Preprod Faucet ↗
                        </a>
                        .
                      </p>
                    ) : (
                      <div className="menu-list">
                        {availableWallets.map((w) => (
                          <button
                            key={w.id}
                            type="button"
                            className="menu-item"
                            disabled={connecting}
                            onClick={() => void handleWalletSelect(w)}
                          >
                            <span className="menu-item-name">
                              {w.icon && <img src={w.icon} alt="" width={18} height={18} />}
                              {w.name}
                            </span>
                            <span style={{ fontSize: 12, color: "var(--ink-subtle)" }}>
                              {connecting ? "Connecting…" : "Preprod →"}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

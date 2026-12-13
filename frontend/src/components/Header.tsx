import { useEffect, useRef, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { formatBps, formatUnits, shortHash } from "../lib/format.js";
import type { CurrencyMode, PriceFeed } from "../lib/price.js";
import type { ProviderKind, ProviderSettings } from "../lib/provider.js";

type WalletInfo = {
  id: string;
  name: string;
  icon?: string;
};

type Props = {
  paused: boolean | null;
  syncError: boolean;
  perfFeeBps: bigint | null;
  exitFeeBps: bigint | null;
  currency: CurrencyMode;
  priceFeed: PriceFeed | null;
  onCurrencyChange: (next: CurrencyMode) => void;
  providerSettings: ProviderSettings;
  onUpdateProvider: (next: ProviderSettings) => void;
  connectedAddress: string | null;
  connectedWalletName: string | null;
  walletAda: bigint | null;
  onConnectWallet: (walletId: string, name: string) => Promise<void>;
  onDisconnectWallet: () => void;
};

export function Header({
  paused,
  syncError,
  perfFeeBps,
  exitFeeBps,
  currency,
  priceFeed,
  onCurrencyChange,
  providerSettings,
  onUpdateProvider,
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

  const [draftKind, setDraftKind] = useState<ProviderKind>(providerSettings.kind);
  const [draftKey, setDraftKey] = useState(providerSettings.apiKey);

  const controlsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraftKind(providerSettings.kind);
    setDraftKey(providerSettings.apiKey);
  }, [providerSettings]);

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
  };

  const handleWalletSelect = async (w: WalletInfo) => {
    setConnecting(true);
    setWalletError(null);
    try {
      await onConnectWallet(w.id, w.name);
      setOpenMenu(null);
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  };

  const handleProviderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateProvider({ kind: draftKind, apiKey: draftKey.trim() });
    setOpenMenu(null);
  };

  return (
    <header className="header">
      <div className="brand-row">
        <span className="brand-mark">
          <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#171615" />
            <path d="M8 11h12v7a6 6 0 0 1-12 0v-7zm12 2h2a2.5 2.5 0 0 1 0 5h-2v-5z" fill="#fafaf8" />
            <path d="M10 8h8v1.8h-8z" fill="#d97706" />
          </svg>
          Latte
        </span>

        <span className="pill">Cardano Preprod</span>

        {paused === null ? (
          <span className={`pill ${syncError ? "pill-paused" : ""}`}>
            {syncError ? "RPC Unavailable" : "Syncing Settings…"}
          </span>
        ) : paused ? (
          <span className="pill pill-paused">
            <span className="pill-dot" />
            Deposits Paused · Redeems Open
          </span>
        ) : (
          <span className="pill pill-live tabular">
            <span className="pill-dot" />
            Live · {formatBps(perfFeeBps ?? 0n)} perf / {formatBps(exitFeeBps ?? 0n)} exit
          </span>
        )}
      </div>

      <div className="header-controls" ref={controlsRef}>
        <div className="currency-toggle" role="group" aria-label="Display currency">
          <button
            type="button"
            className={`currency-btn ${currency === "ADA" ? "currency-btn-active" : ""}`}
            onClick={() => onCurrencyChange("ADA")}
          >
            ADA
          </button>
          <button
            type="button"
            className={`currency-btn tabular ${currency === "USD" ? "currency-btn-active" : ""}`}
            onClick={() => onCurrencyChange("USD")}
          >
            {priceFeed ? `USD ($${priceFeed.usdPerAda.toFixed(3)})` : "USD (N/A)"}
          </button>
        </div>

        <div className="popover-anchor">
          <button
            type="button"
            className="btn"
            aria-expanded={openMenu === "provider"}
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
            Provider: {providerSettings.kind.toUpperCase()}
          </button>

          {openMenu === "provider" && (
            <div className="popover" role="dialog" aria-label="Chain provider settings">
              <h3>Preprod Chain Provider</h3>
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
                <button type="submit" className="btn btn-primary" style={{ width: "100%" }}>
                  Apply Provider
                </button>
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
                setOpenMenu(openMenu === "wallet" ? null : "wallet");
              }}
              onClick={(e) => {
                if (e.detail === 0) {
                  setOpenMenu(openMenu === "wallet" ? null : "wallet");
                }
              }}
            >
              {connectedWalletName}: {shortHash(connectedAddress, 9, 5)} ·{" "}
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
                  <p className="mono" style={{ fontSize: 12, wordBreak: "break-all", margin: "0 0 12px" }}>
                    {connectedAddress}
                  </p>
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
              ) : (
                <div>
                  <h3>Select Cardano Preprod Wallet</h3>
                  {walletError && (
                    <div className="banner banner-error" style={{ marginBottom: 10 }}>
                      {walletError}
                    </div>
                  )}
                  {availableWallets.length === 0 ? (
                    <p style={{ fontSize: 13, color: "var(--ink-muted)", margin: 0 }}>
                      No CIP-30 wallet extension detected. Install{" "}
                      <a href="https://www.lace.io/" target="_blank" rel="noreferrer">
                        Lace
                      </a>{" "}
                      or{" "}
                      <a href="https://eternl.io/" target="_blank" rel="noreferrer">
                        Eternl
                      </a>{" "}
                      and switch it to Preprod.
                    </p>
                  ) : (
                    <div className="menu-list">
                      {availableWallets.map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          className="menu-item"
                          disabled={connecting}
                          onClick={() => handleWalletSelect(w)}
                        >
                          <span>{w.name}</span>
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
    </header>
  );
}

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { BrowserWallet, deserializeAddress, TxBuilder, type TxWallet } from "@meshsdk/core";
import {
  ceilBps,
  depositVaultParts,
  liquidVaultScript,
  previewDeposit,
  previewRedeem,
  redeemVaultParts,
} from "ibnada-labs-off-chain";

import { cardanoscanTx, PREPROD_DEPLOYMENT } from "../lib/deployments.js";
import { formatBps, formatError, formatSharePrice, formatUnits, parseUnits } from "../lib/format.js";
import type { ChainProvider, LiveVaultState } from "../lib/provider.js";
import type { SessionTx } from "./VaultActions.js";

type Mode = "deposit" | "withdraw";
type WalletInfo = { id: string; name: string; icon: string };

type Props = {
  vaults: LiveVaultState[];
  selectedId: "ada" | "lp";
  onSelect: (id: "ada" | "lp") => void;
  provider: ChainProvider;
  paused: boolean;
  exitFeeBps: bigint;
  settingsUtxo: LiveVaultState["utxo"];
  wallet: BrowserWallet | null;
  walletBalances: Record<string, bigint>;
  loading: boolean;
  lastSyncedAt: number;
  onRefresh: () => void;
  onConnectWallet: (id: string, name: string) => Promise<void>;
  onTxSubmitted: (entry: SessionTx) => void;
};

// The one-card deposit / withdraw flow: pick a vault, type an amount,
// press one button. Everything else lives under the drawers below.
export function SimpleVault({
  vaults,
  selectedId,
  onSelect,
  provider,
  paused,
  exitFeeBps,
  settingsUtxo,
  wallet,
  walletBalances,
  loading,
  lastSyncedAt,
  onRefresh,
  onConnectWallet,
  onTxSubmitted,
}: Props) {
  const [mode, setMode] = useState<Mode>("deposit");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneTx, setDoneTx] = useState<string | null>(null);
  const [walletChoices, setWalletChoices] = useState<WalletInfo[] | null>(null);
  const inputId = useId();
  const modeTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setAmount("");
    setError(null);
    setDoneTx(null);
  }, [selectedId]);

  const vault = vaults.find((v) => v.descriptor.id === selectedId) ?? vaults[0]!;
  const d = vault.descriptor;
  const depositing = mode === "deposit";

  const shortUnderlying = d.id === "ada" ? "ADA" : "LP";
  const inSymbol = depositing ? d.underlyingSymbol : d.ticker;
  const outSymbol = depositing ? d.ticker : d.underlyingSymbol;
  const shortInSymbol = depositing ? shortUnderlying : d.ticker;
  const shortOutSymbol = depositing ? d.ticker : shortUnderlying;
  const inDecimals = depositing ? d.underlyingDecimals : d.shareDecimals;
  const outDecimals = depositing ? d.shareDecimals : d.underlyingDecimals;

  const underlyingKey = d.underlyingPolicy ? d.underlyingPolicy + d.underlyingAsset : "lovelace";
  const balance = depositing ? (walletBalances[underlyingKey] ?? 0n) : (walletBalances[d.shareUnit] ?? 0n);
  const walletShares = walletBalances[d.shareUnit] ?? 0n;

  const parsed = useMemo(() => parseUnits(amount, inDecimals), [amount, inDecimals]);
  const valid = parsed !== null && parsed > 0n;
  const exceedsSupply = valid && !depositing && parsed > vault.datum.totalShares;

  let out = 0n;
  let fee = 0n;
  if (valid && depositing) {
    out = previewDeposit(parsed, vault.datum.accountedAssets, vault.datum.totalShares);
  } else if (valid && !exceedsSupply) {
    const gross = previewRedeem(parsed, vault.datum.accountedAssets, vault.datum.totalShares);
    fee = ceilBps(gross, exitFeeBps);
    out = gross - fee;
  }

  const posNet = useMemo(() => {
    if (walletShares <= 0n || vault.datum.totalShares <= 0n) return 0n;
    const clamped = walletShares > vault.datum.totalShares ? vault.datum.totalShares : walletShares;
    const gross = previewRedeem(clamped, vault.datum.accountedAssets, vault.datum.totalShares);
    return gross - ceilBps(gross, exitFeeBps);
  }, [walletShares, vault.datum.accountedAssets, vault.datum.totalShares, exitFeeBps]);

  const script = useMemo(() => {
    const { stakeCredentialHash } = deserializeAddress(d.scriptAddress);
    return liquidVaultScript({
      seedUtxo: d.seedUtxo,
      settings: PREPROD_DEPLOYMENT.settings,
      stakeCredentialHash: stakeCredentialHash || undefined,
      networkId: 0,
    });
  }, [d.seedUtxo, d.scriptAddress]);

  const reset = () => {
    setAmount("");
    setError(null);
    setDoneTx(null);
  };

  const connect = async (w?: WalletInfo) => {
    setError(null);
    setBusy(true);
    try {
      if (!w) {
        const found = (await BrowserWallet.getAvailableWallets()).map((x) => ({
          id: x.id,
          name: x.name,
          icon: x.icon,
        }));
        if (found.length === 0) {
          setError("No Cardano wallet found in this browser. Install Lace or Eternl and set it to Preprod.");
          return;
        }
        if (found.length > 1) {
          setWalletChoices(found);
          return;
        }
        w = found[0]!;
      }
      await onConnectWallet(w.id, w.name);
      setWalletChoices(null);
    } catch (err) {
      setError(formatError(err, "connect"));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wallet) return void connect();
    if (depositing && paused) {
      return setError("Deposits are paused right now. Switch to Withdraw anytime.");
    }
    if (!valid) return setError(`Enter an amount of ${shortInSymbol}.`);
    if (parsed > balance) {
      return setError(`You only have ${formatUnits(balance, inDecimals)} ${shortInSymbol}.`);
    }
    if (exceedsSupply) {
      return setError("Amount exceeds total vault share supply.");
    }
    if (out === 0n) {
      return setError(
        depositing
          ? "Amount is too small to mint at least 1 share unit."
          : "Amount is too small after rounding and exit fee.",
      );
    }

    setBusy(true);
    setError(null);
    setDoneTx(null);
    try {
      const parts = depositing
        ? depositVaultParts({ script, vaultUtxo: vault.utxo, datum: vault.datum, settingsUtxo, amount: parsed })
        : redeemVaultParts({ script, vaultUtxo: vault.utxo, datum: vault.datum, settingsUtxo, exitFeeBps, shares: parsed });
      const built = await new TxBuilder({ network: "preprod", provider }).build(parts, {
        payer: wallet as unknown as TxWallet,
      });
      await built.sign();
      await built.submit();
      setDoneTx(built.txHash);
      setAmount("");
      onTxSubmitted({
        txHash: built.txHash,
        action: depositing ? "Deposit" : "Redeem",
        vaultTicker: d.ticker,
        detail: `${formatUnits(parsed, inDecimals)} ${shortInSymbol}`,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      setError(formatError(err, "tx"));
    } finally {
      setBusy(false);
    }
  };

  const setMax = () => {
    setError(null);
    setDoneTx(null);
    if (depositing && d.id === "ada") {
      if (balance <= 3_000_000n) {
        setError("Keep at least 3 ADA in your wallet for Cardano network fees and min-UTxO change.");
        return;
      }
      setAmount(formatUnits(balance - 3_000_000n, inDecimals, inDecimals).replace(/,/g, ""));
      return;
    }
    setAmount(formatUnits(balance, inDecimals, inDecimals).replace(/,/g, ""));
  };

  const insufficient = wallet !== null && valid && parsed > balance;
  const tooSmall = valid && !exceedsSupply && out === 0n;
  const blocked =
    busy ||
    (wallet !== null &&
      (!valid || (depositing && paused) || insufficient || exceedsSupply || tooSmall));

  let label: string;
  if (busy) label = wallet ? "Confirm in your wallet…" : "Connecting…";
  else if (!wallet) label = "Connect wallet";
  else if (depositing && paused) label = "Deposits paused";
  else if (!valid) label = "Enter an amount";
  else if (insufficient) label = `Insufficient ${shortInSymbol} balance`;
  else if (exceedsSupply) label = "Exceeds vault supply";
  else if (tooSmall) label = "Amount too small";
  else label = depositing ? `Deposit ${shortInSymbol}` : `Withdraw ${shortUnderlying}`;

  return (
    <form className="sv" onSubmit={submit}>
      <div className="sv-modes" role="tablist" aria-label="Deposit or withdraw">
        {(["deposit", "withdraw"] as const).map((m, idx) => (
          <button
            key={m}
            ref={(el) => {
              modeTabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={mode === m}
            tabIndex={mode === m ? 0 : -1}
            className={`sv-mode ${mode === m ? "sv-mode-on" : ""}`}
            onClick={() => {
              setMode(m);
              reset();
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                const nextMode: Mode = mode === "deposit" ? "withdraw" : "deposit";
                setMode(nextMode);
                reset();
                modeTabRefs.current[nextMode === "deposit" ? 0 : 1]?.focus();
              }
            }}
          >
            {m === "deposit" ? "Deposit" : "Withdraw"}
          </button>
        ))}
      </div>

      <div className="sv-vaults" role="radiogroup" aria-label="Vault">
        {vaults.map((v) => {
          const unit = v.descriptor.id === "ada" ? "ADA" : "LP";
          return (
            <button
              key={v.descriptor.id}
              type="button"
              role="radio"
              aria-checked={v.descriptor.id === selectedId}
              className={`sv-vault ${v.descriptor.id === selectedId ? "sv-vault-on" : ""}`}
              onClick={() => {
                onSelect(v.descriptor.id as "ada" | "lp");
                reset();
              }}
            >
              <span className="sv-vault-name">{v.descriptor.id === "ada" ? "ADA" : "LP token"}</span>
              <span className="sv-vault-sub tabular">
                1 {v.descriptor.ticker} = {formatSharePrice(v.sharePriceScaled)} {unit}
              </span>
            </button>
          );
        })}
      </div>

      {depositing && paused && (
        <p className="sv-msg sv-msg-err" role="status">
          Deposits are paused by protocol settings. Switch to Withdraw anytime.
        </p>
      )}

      <div className="sv-box">
        <div className="sv-box-head">
          <label htmlFor={inputId}>
            You {depositing ? "deposit" : "withdraw"}
            {depositing && d.id === "lp" ? " (MIN_ADA_USDC_LP)" : ""}
          </label>
          {wallet &&
            (balance > 0n ? (
              <button type="button" className="sv-max tabular" onClick={setMax}>
                Balance {formatUnits(balance, inDecimals)} · Max
              </button>
            ) : (
              <span className="sv-bal tabular">Balance 0 {shortInSymbol}</span>
            ))}
        </div>
        <div className="sv-row">
          <input
            id={inputId}
            className="sv-input tabular"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            placeholder="0"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(null);
            }}
          />
          <label htmlFor={inputId} className="sv-unit" title={inSymbol}>
            {shortInSymbol}
          </label>
        </div>
      </div>

      <div className="sv-arrow" aria-hidden="true">↓</div>

      <div className="sv-box sv-box-out">
        <div className="sv-box-head">
          <span>You get</span>
        </div>
        <div className="sv-row">
          <output className="sv-input sv-out tabular" htmlFor={inputId}>
            {exceedsSupply ? "—" : valid ? formatUnits(out, outDecimals) : "0"}
          </output>
          <span className="sv-unit" title={outSymbol}>
            {shortOutSymbol}
          </span>
        </div>
      </div>

      {exceedsSupply ? (
        <p className="sv-note sv-note-warn">
          Amount exceeds total vault share supply ({formatUnits(vault.datum.totalShares, d.shareDecimals)} {d.ticker}).
        </p>
      ) : tooSmall ? (
        <p className="sv-note sv-note-warn">
          {depositing
            ? "Amount is too small to mint at least 1 share unit."
            : "Amount is too small after rounding and exit fee."}
        </p>
      ) : (
        <p className="sv-note tabular">
          {depositing
            ? `1 ${d.ticker} = ${formatSharePrice(vault.sharePriceScaled)} ${shortUnderlying}. It grows as the vault earns.`
            : `Exit fee ${formatBps(exitFeeBps)}${valid ? ` (${formatUnits(fee, d.underlyingDecimals)} ${shortUnderlying})` : ""}. Withdrawals never pause.`}
        </p>
      )}

      {wallet && walletShares > 0n && (
        <p className="sv-pos tabular">
          Your position: <strong>{formatUnits(walletShares, d.shareDecimals)} {d.ticker}</strong> (≈{" "}
          {formatUnits(posNet, d.underlyingDecimals)} {shortUnderlying} net)
        </p>
      )}

      {wallet && balance === 0n && (
        <p className="sv-hint">
          {depositing && d.id === "lp" ? (
            <>
              <span className="mono">MIN_ADA_USDC_LP</span> is a Preprod demo LP token. Switch to the{" "}
              <button
                type="button"
                className="sv-foot-btn"
                onClick={() => onSelect("ada")}
              >
                ADA vault
              </button>{" "}
              to test with Preprod tADA.
            </>
          ) : depositing && d.id === "ada" ? (
            <>
              Your Preprod wallet holds 0 ADA. Get free test ADA from the{" "}
              <a
                href="https://docs.cardano.org/cardano-testnets/tools/faucet"
                target="_blank"
                rel="noopener noreferrer"
              >
                Cardano Preprod Faucet ↗
              </a>
              .
            </>
          ) : (
            <>You hold 0 {d.ticker}. Switch to Deposit first to mint liquid shares.</>
          )}
        </p>
      )}

      {walletChoices && !wallet && (
        <div className="sv-wallets">
          {walletChoices.map((w) => (
            <button key={w.id} type="button" className="sv-wallet" onClick={() => void connect(w)} disabled={busy}>
              {w.icon && <img src={w.icon} alt="" width={22} height={22} />}
              {w.name}
            </button>
          ))}
          <button
            type="button"
            className="sv-wallet sv-wallet-cancel"
            onClick={() => setWalletChoices(null)}
          >
            Cancel
          </button>
        </div>
      )}

      {error && (
        <p className="sv-msg sv-msg-err" role="alert">
          {error}
        </p>
      )}
      {doneTx && (
        <p className="sv-msg sv-msg-ok" role="status">
          Submitted.{" "}
          <a href={cardanoscanTx(doneTx)} target="_blank" rel="noopener noreferrer">
            View transaction ↗
          </a>{" "}
          Balances update after Preprod confirmation.{" "}
          <button type="button" className="sv-foot-btn" onClick={onRefresh}>
            Refresh now
          </button>
        </p>
      )}

      <button
        type="submit"
        className="btn btn-accent sv-go"
        disabled={blocked}
      >
        {label}
      </button>

      <p className="sv-foot tabular">
        Cardano Preprod · Updated {new Date(lastSyncedAt).toLocaleTimeString()} ·{" "}
        <button type="button" className="sv-foot-btn" onClick={onRefresh} disabled={loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </p>
    </form>
  );
}

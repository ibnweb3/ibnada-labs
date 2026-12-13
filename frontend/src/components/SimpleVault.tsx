import { useId, useMemo, useState } from "react";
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
import { formatBps, formatSharePrice, formatUnits, parseUnits } from "../lib/format.js";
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
  onConnectWallet: (id: string, name: string) => Promise<void>;
  onTxSubmitted: (entry: SessionTx) => void;
};

// The one-card deposit / withdraw flow: pick a vault, type an amount,
// press one button. Everything else lives under "More" on the page.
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

  const vault = vaults.find((v) => v.descriptor.id === selectedId) ?? vaults[0]!;
  const d = vault.descriptor;
  const depositing = mode === "deposit";

  const inSymbol = depositing ? d.underlyingSymbol : d.ticker;
  const outSymbol = depositing ? d.ticker : d.underlyingSymbol;
  const inDecimals = depositing ? d.underlyingDecimals : d.shareDecimals;
  const outDecimals = depositing ? d.shareDecimals : d.underlyingDecimals;

  const underlyingKey = d.underlyingPolicy ? d.underlyingPolicy + d.underlyingAsset : "lovelace";
  const balance = depositing ? (walletBalances[underlyingKey] ?? 0n) : (walletBalances[d.shareUnit] ?? 0n);

  const parsed = useMemo(() => parseUnits(amount, inDecimals), [amount, inDecimals]);
  const valid = parsed !== null && parsed > 0n;

  let out = 0n;
  let fee = 0n;
  if (valid && depositing) {
    out = previewDeposit(parsed, vault.datum.accountedAssets, vault.datum.totalShares);
  } else if (valid && parsed <= vault.datum.totalShares) {
    const gross = previewRedeem(parsed, vault.datum.accountedAssets, vault.datum.totalShares);
    fee = ceilBps(gross, exitFeeBps);
    out = gross - fee;
  }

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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wallet) return void connect();
    if (!valid) return setError(`Enter an amount of ${inSymbol}.`);
    if (parsed > balance) return setError(`You only have ${formatUnits(balance, inDecimals)} ${inSymbol}.`);
    if (depositing && paused) return setError("Deposits are paused right now. Withdrawals still work.");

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
        detail: `${formatUnits(parsed, inDecimals)} ${inSymbol}`,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const setMax = () => {
    let max = balance;
    // Leave ADA for the transaction fee and the change output.
    if (depositing && d.id === "ada") max = balance > 3_000_000n ? balance - 3_000_000n : 0n;
    setAmount(formatUnits(max, inDecimals, inDecimals).replace(/,/g, ""));
  };

  let label: string;
  if (busy) label = wallet ? "Confirm in your wallet…" : "Connecting…";
  else if (!wallet) label = "Connect wallet";
  else if (!valid) label = "Enter an amount";
  else label = depositing ? `Deposit ${d.underlyingSymbol}` : `Withdraw ${d.underlyingSymbol}`;

  return (
    <form className="sv" onSubmit={submit}>
      <div className="sv-modes" role="tablist" aria-label="Deposit or withdraw">
        {(["deposit", "withdraw"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className={`sv-mode ${mode === m ? "sv-mode-on" : ""}`}
            onClick={() => {
              setMode(m);
              reset();
            }}
          >
            {m === "deposit" ? "Deposit" : "Withdraw"}
          </button>
        ))}
      </div>

      <div className="sv-vaults" role="radiogroup" aria-label="Vault">
        {vaults.map((v) => (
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
              1 {v.descriptor.ticker} = {formatSharePrice(v.sharePriceScaled)}
            </span>
          </button>
        ))}
      </div>

      <div className="sv-box">
        <div className="sv-box-head">
          <label htmlFor={inputId}>You {depositing ? "deposit" : "withdraw"}</label>
          {wallet && (
            <button type="button" className="sv-max tabular" onClick={setMax}>
              Balance {formatUnits(balance, inDecimals)} · Max
            </button>
          )}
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
          <span className="sv-unit">{inSymbol}</span>
        </div>
      </div>

      <div className="sv-arrow" aria-hidden="true">↓</div>

      <div className="sv-box sv-box-out">
        <div className="sv-box-head">
          <span>You get</span>
        </div>
        <div className="sv-row">
          <output className="sv-input sv-out tabular" htmlFor={inputId}>
            {valid ? formatUnits(out, outDecimals) : "0"}
          </output>
          <span className="sv-unit">{outSymbol}</span>
        </div>
      </div>

      <p className="sv-note tabular">
        {depositing
          ? `1 ${d.ticker} = ${formatSharePrice(vault.sharePriceScaled)} ${d.underlyingSymbol}. It grows as the vault earns.`
          : `Exit fee ${formatBps(exitFeeBps)}${valid ? ` (${formatUnits(fee, d.underlyingDecimals)} ${d.underlyingSymbol})` : ""}. Withdrawals never pause.`}
      </p>

      {walletChoices && !wallet && (
        <div className="sv-wallets">
          {walletChoices.map((w) => (
            <button key={w.id} type="button" className="sv-wallet" onClick={() => void connect(w)} disabled={busy}>
              {w.icon && <img src={w.icon} alt="" width={22} height={22} />}
              {w.name}
            </button>
          ))}
        </div>
      )}

      {error && (
        <p className="sv-msg sv-msg-err" role="alert">
          {error}
        </p>
      )}
      {doneTx && (
        <p className="sv-msg sv-msg-ok" role="status">
          Done.{" "}
          <a href={cardanoscanTx(doneTx)} target="_blank" rel="noreferrer">
            View transaction ↗
          </a>{" "}
          Balances update in about a minute.
        </p>
      )}

      <button
        type="submit"
        className="btn btn-accent sv-go"
        disabled={busy || (wallet !== null && !valid)}
      >
        {label}
      </button>

      <p className="sv-foot">Cardano Preprod (testnet). Use a wallet set to Preprod.</p>
    </form>
  );
}

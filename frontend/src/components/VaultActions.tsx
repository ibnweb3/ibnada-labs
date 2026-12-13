import { useId, useMemo, useState } from "react";
import {
  type BrowserWallet,
  deserializeAddress,
  TxBuilder,
  type TxWallet,
} from "@meshsdk/core";
import {
  ceilBps,
  claimFeesParts,
  depositVaultParts,
  harvestVaultParts,
  liquidVaultScript,
  previewDeposit,
  previewRedeem,
  redeemVaultParts,
  sharePriceScaled,
  transferSharesParts,
} from "ibnada-labs-off-chain";

import { cardanoscanTx, PREPROD_DEPLOYMENT } from "../lib/deployments.js";
import { formatBps, formatSharePrice, formatUnits, parseUnits, shortHash } from "../lib/format.js";
import type { ChainProvider, LiveVaultState } from "../lib/provider.js";

type Tab = "deposit" | "transfer" | "harvest" | "redeem";

export type SessionTx = {
  txHash: string;
  action: string;
  vaultTicker: string;
  detail: string;
  timestamp: string;
};

type Props = {
  vault: LiveVaultState;
  provider: ChainProvider;
  snapshotPaused: boolean;
  perfFeeBps: bigint;
  exitFeeBps: bigint;
  treasuryAddress: string;
  settingsUtxo: LiveVaultState["utxo"];
  wallet: BrowserWallet | null;
  walletPkh: string | null;
  walletBalances: Record<string, bigint>;
  onTxSubmitted: (entry: SessionTx) => void;
};

export function VaultActions({
  vault,
  provider,
  snapshotPaused,
  perfFeeBps,
  exitFeeBps,
  treasuryAddress,
  settingsUtxo,
  wallet,
  walletPkh,
  walletBalances,
  onTxSubmitted,
}: Props) {
  const [tab, setTab] = useState<Tab>("deposit");
  const [amountInput, setAmountInput] = useState("");
  const [recipientInput, setRecipientInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const amountId = useId();
  const recipientId = useId();
  const d = vault.descriptor;

  const underlyingKey = d.underlyingPolicy
    ? d.underlyingPolicy + d.underlyingAsset
    : "lovelace";
  const walletUnderlying = walletBalances[underlyingKey] ?? 0n;
  const walletShares = walletBalances[d.shareUnit] ?? 0n;

  const parsedUnderlying = useMemo(
    () => parseUnits(amountInput, d.underlyingDecimals),
    [amountInput, d.underlyingDecimals],
  );
  const parsedShares = useMemo(
    () => parseUnits(amountInput, d.shareDecimals),
    [amountInput, d.shareDecimals],
  );

  const script = useMemo(() => {
    const { stakeCredentialHash } = deserializeAddress(d.scriptAddress);
    return liquidVaultScript({
      seedUtxo: d.seedUtxo,
      settings: PREPROD_DEPLOYMENT.settings,
      stakeCredentialHash: stakeCredentialHash || undefined,
      networkId: 0,
    });
  }, [d.seedUtxo, d.scriptAddress]);

  const isStrategist =
    walletPkh !== null &&
    vault.datum.strategist.kind === "key" &&
    vault.datum.strategist.hash === walletPkh;

  const runTx = async (
    actionLabel: string,
    detail: string,
    buildParts: () => ReturnType<typeof depositVaultParts>,
  ) => {
    if (!wallet) {
      setErrorMsg("Connect a Preprod CIP-30 wallet first.");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setLastTx(null);
    try {
      const builder = new TxBuilder({ network: "preprod", provider });
      const built = await builder.build(buildParts(), {
        payer: wallet as unknown as TxWallet,
      });
      await built.sign();
      await built.submit();
      setLastTx(built.txHash);
      setAmountInput("");
      onTxSubmitted({
        txHash: built.txHash,
        action: actionLabel,
        vaultTicker: d.ticker,
        detail,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (snapshotPaused) {
      setErrorMsg("Deposits are currently paused in ContractsLibrary Settings.");
      return;
    }
    if (!parsedUnderlying || parsedUnderlying <= 0n) {
      setErrorMsg(`Enter a valid ${d.underlyingSymbol} amount.`);
      return;
    }
    await runTx(
      "Deposit",
      `${formatUnits(parsedUnderlying, d.underlyingDecimals)} ${d.underlyingSymbol}`,
      () =>
        depositVaultParts({
          script,
          vaultUtxo: vault.utxo,
          datum: vault.datum,
          settingsUtxo,
          amount: parsedUnderlying,
        }),
    );
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedShares || parsedShares <= 0n) {
      setErrorMsg(`Enter a valid ${d.ticker} amount.`);
      return;
    }
    if (!recipientInput.trim().startsWith("addr_test1")) {
      setErrorMsg("Enter a valid Cardano Preprod address (addr_test1…).");
      return;
    }
    await runTx(
      "Transfer",
      `${formatUnits(parsedShares, d.shareDecimals)} ${d.ticker} → ${shortHash(recipientInput.trim(), 10, 6)}`,
      () =>
        transferSharesParts({
          shareUnit: d.shareUnit,
          quantity: parsedShares,
          recipientAddress: recipientInput.trim(),
        }),
    );
  };

  const handleHarvest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedUnderlying || parsedUnderlying <= 0n) {
      setErrorMsg(`Enter a valid positive ${d.underlyingSymbol} yield amount.`);
      return;
    }
    if (!isStrategist) {
      setErrorMsg(
        `Only the vault strategist (${shortHash(vault.datum.strategist.hash, 8, 6)}) can harvest yield.`,
      );
      return;
    }
    await runTx(
      "Harvest",
      `+${formatUnits(parsedUnderlying, d.underlyingDecimals)} ${d.underlyingSymbol} yield`,
      () =>
        harvestVaultParts({
          script,
          vaultUtxo: vault.utxo,
          datum: vault.datum,
          settingsUtxo,
          perfFeeBps,
          yieldAmount: parsedUnderlying,
        }),
    );
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parsedShares || parsedShares <= 0n || parsedShares > vault.datum.totalShares) {
      setErrorMsg(`Enter a valid ${d.ticker} share amount.`);
      return;
    }
    await runTx(
      "Redeem",
      `${formatUnits(parsedShares, d.shareDecimals)} ${d.ticker}`,
      () =>
        redeemVaultParts({
          script,
          vaultUtxo: vault.utxo,
          datum: vault.datum,
          settingsUtxo,
          exitFeeBps,
          shares: parsedShares,
        }),
    );
  };

  const handleClaimFees = async () => {
    if (vault.datum.accruedFees <= 0n) {
      setErrorMsg("No accrued protocol fees to claim.");
      return;
    }
    await runTx(
      "ClaimFees",
      `${formatUnits(vault.datum.accruedFees, d.underlyingDecimals)} ${d.underlyingSymbol} → treasury`,
      () =>
        claimFeesParts({
          script,
          vaultUtxo: vault.utxo,
          datum: vault.datum,
          settingsUtxo,
          treasuryAddress,
        }),
    );
  };

  // Previews
  const depositSharesOut =
    parsedUnderlying && parsedUnderlying > 0n
      ? previewDeposit(parsedUnderlying, vault.datum.accountedAssets, vault.datum.totalShares)
      : 0n;

  const redeemGross =
    parsedShares && parsedShares > 0n && parsedShares <= vault.datum.totalShares
      ? previewRedeem(parsedShares, vault.datum.accountedAssets, vault.datum.totalShares)
      : 0n;
  const redeemFee = ceilBps(redeemGross, exitFeeBps);
  const redeemNet = redeemGross - redeemFee;

  const harvestFee =
    parsedUnderlying && parsedUnderlying > 0n ? ceilBps(parsedUnderlying, perfFeeBps) : 0n;
  const harvestNet =
    parsedUnderlying && parsedUnderlying > 0n ? parsedUnderlying - harvestFee : 0n;
  const postHarvestPrice = sharePriceScaled(
    vault.datum.accountedAssets + harvestNet,
    vault.datum.totalShares,
  );

  return (
    <div className="card">
      <div className="section-head" style={{ marginBottom: 12 }}>
        <h2>Interact with {d.ticker}</h2>
        <span className="mono" style={{ fontSize: 12, color: "var(--ink-subtle)" }}>
          {d.name}
        </span>
      </div>

      <div className="tabs" role="tablist" aria-label="Vault actions">
        {(["deposit", "transfer", "harvest", "redeem"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={`tab-btn ${tab === t ? "tab-btn-active" : ""}`}
            onClick={() => {
              setTab(t);
              setErrorMsg(null);
              setLastTx(null);
            }}
          >
            {t === "deposit" && "Deposit"}
            {t === "transfer" && "Send Shares"}
            {t === "harvest" && "Compound Yield"}
            {t === "redeem" && "Withdraw"}
          </button>
        ))}
      </div>

      <div className="wallet-strip tabular">
        <span>
          Wallet {d.underlyingSymbol}:{" "}
          <strong>
            {wallet ? formatUnits(walletUnderlying, d.underlyingDecimals) : "—"}
          </strong>
        </span>
        <span>
          Wallet {d.ticker}:{" "}
          <strong>{wallet ? formatUnits(walletShares, d.shareDecimals) : "—"}</strong>
        </span>
      </div>

      {errorMsg && (
        <div className="banner banner-error" role="alert">
          <span style={{ wordBreak: "break-word" }}>{errorMsg}</span>
        </div>
      )}

      {lastTx && (
        <div className="banner banner-success" role="status">
          <span>
            Submitted{" "}
            <a href={cardanoscanTx(lastTx)} target="_blank" rel="noreferrer" className="mono">
              {shortHash(lastTx, 10, 8)} ↗
            </a>{" "}
            (updates after preprod block confirmation)
          </span>
        </div>
      )}

      {tab === "deposit" && (
        <form onSubmit={handleDeposit}>
          {snapshotPaused && (
            <div className="note-box" style={{ borderColor: "#fecaca", color: "var(--red)" }}>
              Deposits are paused by ContractsLibrary Settings. Switch to Redeem to withdraw anytime.
            </div>
          )}
          <div className="field">
            <div className="field-head">
              <label htmlFor={amountId}>Deposit {d.underlyingSymbol}</label>
              {wallet && walletUnderlying > 0n && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setAmountInput(
                      formatUnits(
                        d.id === "ada" && walletUnderlying > 3_000_000n
                          ? walletUnderlying - 3_000_000n
                          : walletUnderlying,
                        d.underlyingDecimals,
                      ).replace(/,/g, ""),
                    )
                  }
                >
                  Max
                </button>
              )}
            </div>
            <div className="input-wrap">
              <input
                id={amountId}
                className="input input-with-unit tabular"
                type="text"
                inputMode="decimal"
                spellCheck={false}
                autoComplete="off"
                placeholder={d.underlyingDecimals > 0 ? "10.0" : "100"}
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                required
              />
              <label htmlFor={amountId} className="input-unit">
                {d.underlyingSymbol}
              </label>
            </div>
          </div>

          <div className="preview-box tabular">
            <div className="preview-row">
              <span>You receive (liquid {d.ticker})</span>
              <strong>
                {formatUnits(depositSharesOut, d.shareDecimals)} {d.ticker}
              </strong>
            </div>
            <div className="preview-row">
              <span>Current share rate</span>
              <span>
                1 {d.ticker} = {formatSharePrice(vault.sharePriceScaled)} {d.underlyingSymbol}
              </span>
            </div>
          </div>

          <button type="submit" className="btn btn-accent" style={{ width: "100%" }} disabled={submitting}>
            {submitting ? "Building & Signing…" : `Deposit ${d.underlyingSymbol} for ${d.ticker}`}
          </button>
        </form>
      )}

      {tab === "transfer" && (
        <form onSubmit={handleTransfer}>
          <div className="note-box">
            {d.ticker} is a standard Cardano native asset. Send it to any wallet or protocol while your
            deposited {d.underlyingSymbol} stays inside the vault earning yield.
          </div>
          <div className="field">
            <div className="field-head">
              <label htmlFor={amountId}>Shares to Send ({d.ticker})</label>
              {wallet && walletShares > 0n && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setAmountInput(formatUnits(walletShares, d.shareDecimals, d.shareDecimals).replace(/,/g, ""))
                  }
                >
                  Max
                </button>
              )}
            </div>
            <div className="input-wrap">
              <input
                id={amountId}
                className="input input-with-unit tabular"
                type="text"
                inputMode="decimal"
                spellCheck={false}
                autoComplete="off"
                placeholder="5.0"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                required
              />
              <label htmlFor={amountId} className="input-unit">
                {d.ticker}
              </label>
            </div>
          </div>

          <div className="field">
            <div className="field-head">
              <label htmlFor={recipientId}>Recipient Preprod Address</label>
            </div>
            <input
              id={recipientId}
              className="input mono"
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder="addr_test1…"
              value={recipientInput}
              onChange={(e) => setRecipientInput(e.target.value)}
              required
            />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: "100%" }} disabled={submitting}>
            {submitting ? "Building & Signing…" : `Send Liquid ${d.ticker}`}
          </button>
        </form>
      )}

      {tab === "harvest" && (
        <div>
          <form onSubmit={handleHarvest}>
            <div className="note-box">
              Strategist credential:{" "}
              <span className="mono">{shortHash(vault.datum.strategist.hash, 10, 6)}</span>
              {wallet
                ? isStrategist
                  ? " (connected wallet matches strategist)."
                  : " (connected wallet is not strategist; validator rejects unauthorized harvests)."
                : "."}
            </div>
            <div className="field">
              <div className="field-head">
                <label htmlFor={amountId}>Yield to Compound ({d.underlyingSymbol})</label>
              </div>
              <div className="input-wrap">
                <input
                  id={amountId}
                  className="input input-with-unit tabular"
                  type="text"
                  inputMode="decimal"
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={d.underlyingDecimals > 0 ? "2.0" : "50"}
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  required
                />
                <label htmlFor={amountId} className="input-unit">
                  {d.underlyingSymbol}
                </label>
              </div>
            </div>

            <div className="preview-box tabular">
              <div className="preview-row">
                <span>Performance fee ({formatBps(perfFeeBps)})</span>
                <span>
                  {formatUnits(harvestFee, d.underlyingDecimals)} {d.underlyingSymbol}
                </span>
              </div>
              <div className="preview-row">
                <span>Compounded to {d.ticker} holders</span>
                <strong>
                  {formatUnits(harvestNet, d.underlyingDecimals)} {d.underlyingSymbol}
                </strong>
              </div>
              <div className="preview-row">
                <span>New share price</span>
                <span>
                  1 {d.ticker} = {formatSharePrice(postHarvestPrice)} {d.underlyingSymbol}
                </span>
              </div>
            </div>

            <button type="submit" className="btn btn-primary" style={{ width: "100%" }} disabled={submitting}>
              {submitting ? "Building & Signing…" : `Harvest & Compound ${d.underlyingSymbol}`}
            </button>
          </form>

          <hr className="divider" />

          <div className="preview-box tabular" style={{ marginBottom: 10 }}>
            <div className="preview-row">
              <span>Accrued protocol fees ready to flush</span>
              <strong>
                {formatUnits(vault.datum.accruedFees, d.underlyingDecimals)} {d.underlyingSymbol}
              </strong>
            </div>
            <div className="preview-row">
              <span>Treasury destination</span>
              <span className="mono">{shortHash(treasuryAddress, 10, 6)}</span>
            </div>
          </div>

          <button
            type="button"
            className="btn"
            style={{ width: "100%" }}
            disabled={submitting}
            onClick={handleClaimFees}
          >
            Claim Accrued Fees to Treasury
          </button>
        </div>
      )}

      {tab === "redeem" && (
        <form onSubmit={handleRedeem}>
          <div className="note-box">
            Redemptions burn your {d.ticker} and release principal + harvested yield. Always open even
            when protocol deposits are paused.
          </div>
          <div className="field">
            <div className="field-head">
              <label htmlFor={amountId}>Shares to Burn ({d.ticker})</label>
              {wallet && walletShares > 0n && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    setAmountInput(formatUnits(walletShares, d.shareDecimals, d.shareDecimals).replace(/,/g, ""))
                  }
                >
                  Max
                </button>
              )}
            </div>
            <div className="input-wrap">
              <input
                id={amountId}
                className="input input-with-unit tabular"
                type="text"
                inputMode="decimal"
                spellCheck={false}
                autoComplete="off"
                placeholder="5.0"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                required
              />
              <label htmlFor={amountId} className="input-unit">
                {d.ticker}
              </label>
            </div>
          </div>

          <div className="preview-box tabular">
            <div className="preview-row">
              <span>Gross value</span>
              <span>
                {formatUnits(redeemGross, d.underlyingDecimals)} {d.underlyingSymbol}
              </span>
            </div>
            <div className="preview-row">
              <span>Exit fee ({formatBps(exitFeeBps)})</span>
              <span>
                -{formatUnits(redeemFee, d.underlyingDecimals)} {d.underlyingSymbol}
              </span>
            </div>
            <div className="preview-row">
              <span>Net payout to your wallet</span>
              <strong>
                {formatUnits(redeemNet, d.underlyingDecimals)} {d.underlyingSymbol}
              </strong>
            </div>
          </div>

          <button type="submit" className="btn btn-accent" style={{ width: "100%" }} disabled={submitting}>
            {submitting ? "Building & Signing…" : `Redeem ${d.ticker} for ${d.underlyingSymbol}`}
          </button>
        </form>
      )}
    </div>
  );
}

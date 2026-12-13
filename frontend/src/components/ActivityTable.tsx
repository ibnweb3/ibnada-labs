import { cardanoscanTx, PREPROD_DEPLOYMENT } from "../lib/deployments.js";
import { shortHash } from "../lib/format.js";
import type { SessionTx } from "./VaultActions.js";

type Props = {
  sessionTxs: SessionTx[];
};

type ProofRow = {
  txHash: string;
  component: string;
  action: string;
  source: string;
};

const HISTORICAL_PROOFS: ProofRow[] = [
  {
    txHash: PREPROD_DEPLOYMENT.settings.tx,
    component: "ContractsLibrary Settings",
    action: "Launch VaultProtocolSettings (10% perf / 0.25% exit)",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.smartWalletTreasury.mintTx,
    component: "ContractsLibrary Smart Wallet",
    action: "Mint treasury + register spending limit & fee cap",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.smartWalletTreasury.spendTx,
    component: "ContractsLibrary Smart Wallet",
    action: "Spend 2 ADA via withdraw-0 policy scripts",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.adaTransactions.initTx,
    component: "lADA Vault",
    action: "InitVault (script address with a stake credential)",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.adaTransactions.depositTx,
    component: "lADA Vault",
    action: "Deposit 20 ADA -> mint liquid lADA shares",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.adaTransactions.transferTx,
    component: "lADA Vault",
    action: "Transfer half liquid lADA shares to User 2",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.adaTransactions.harvestTx,
    component: "lADA Vault",
    action: "Harvest +5 ADA yield (share price -> 1.224999)",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.adaTransactions.redeemTx,
    component: "lADA Vault",
    action: "User 2 redeems transferred lADA for ADA + yield",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.adaTransactions.claimFeesTx,
    component: "lADA Vault",
    action: "ClaimFees to treasury (tagged OutputReference)",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.lpTransactions.initTx,
    component: "lLP Vault",
    action: "InitVault for MIN_ADA_USDC_LP",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.lpTransactions.depositTx,
    component: "lLP Vault",
    action: "Deposit 1,000 MIN_ADA_USDC_LP -> mint liquid lLP shares",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.lpTransactions.harvestTx,
    component: "lLP Vault",
    action: "Harvest +100 LP yield (share price -> 1.089910)",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.lpTransactions.redeemTx,
    component: "lLP Vault",
    action: "User 1 redeems half liquid lLP shares for LP + yield",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.lpTransactions.claimFeesTx,
    component: "lLP Vault",
    action: "ClaimFees in native LP tokens to treasury",
    source: "Preprod Deploy",
  },
  {
    txHash: PREPROD_DEPLOYMENT.composableZap.tx,
    component: "Atomic Multi-Protocol Zap",
    action: "1 tx: Deposit 2 ADA (lADA) + 50 LP (lLP) + foreign ZAP_RECEIPT mint",
    source: "Preprod Composability",
  },
];

export function ActivityTable({ sessionTxs }: Props) {
  return (
    <section aria-labelledby="proof-heading">
      <div className="section-head">
        <h2 id="proof-heading">On-Chain Preprod Proof &amp; Session Activity</h2>
        <span style={{ fontSize: 12, color: "var(--ink-subtle)" }}>
          All hashes link directly to Preprod Cardanoscan
        </span>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Component</th>
              <th>Action</th>
              <th>Transaction</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {sessionTxs.map((tx) => (
              <tr key={tx.txHash}>
                <td>
                  <strong>{tx.vaultTicker}</strong>
                </td>
                <td>
                  {tx.action} — {tx.detail}
                </td>
                <td className="mono">
                  <a href={cardanoscanTx(tx.txHash)} target="_blank" rel="noreferrer">
                    {shortHash(tx.txHash, 10, 8)} ↗
                  </a>
                </td>
                <td>
                  <span className="pill pill-live">This session</span>
                </td>
              </tr>
            ))}

            {HISTORICAL_PROOFS.map((row) => (
              <tr key={row.txHash}>
                <td>{row.component}</td>
                <td>{row.action}</td>
                <td className="mono">
                  <a href={cardanoscanTx(row.txHash)} target="_blank" rel="noreferrer">
                    {shortHash(row.txHash, 10, 8)} ↗
                  </a>
                </td>
                <td>{row.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

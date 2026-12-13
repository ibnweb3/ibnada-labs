import { type ReactNode, useEffect, useRef, useState } from "react";

import { cardanoscanTx, PREPROD_DEPLOYMENT } from "../lib/deployments.js";
import { formatSharePrice, formatUnits, shortHash } from "../lib/format.js";
import type { ProtocolSnapshot } from "../lib/provider.js";

/* ------------------------------------------------------------------ */
/* Hero: one line, one picture, one button                             */
/* ------------------------------------------------------------------ */

type HeroProps = {
  snapshot: ProtocolSnapshot | null;
  loading: boolean;
  fetchError: string | null;
  onRetry: () => void;
};

export function Hero({ snapshot, loading, fetchError, onRetry }: HeroProps) {
  const heroRef = useRef<HTMLElement | null>(null);
  const [offscreen, setOffscreen] = useState(false);

  useEffect(() => {
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry) setOffscreen(!entry.isIntersecting);
      },
      { threshold: 0.05 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const ada = snapshot?.vaults.ada ?? null;
  const rate = ada ? Number(ada.sharePriceScaled) / 1_000_000 : null;

  return (
    <section
      ref={heroRef}
      className={`hero3 ${offscreen ? "is-offscreen" : ""}`}
      aria-labelledby="hero-title"
    >
      <p className="hero3-live tabular">
        {ada ? (
          <>
            ₳{formatUnits(ada.datum.accountedAssets, 6, 2)} in the vault · 1 lADA ={" "}
            {formatSharePrice(ada.sharePriceScaled)} ADA
            {snapshot?.settings.paused ? " · Deposits paused" : ""}
          </>
        ) : fetchError && !loading ? (
          <>
            Could not reach Cardano Preprod ·{" "}
            <button type="button" className="hero3-retry" onClick={onRetry}>
              Try again
            </button>
          </>
        ) : (
          "Reading Cardano Preprod…"
        )}
      </p>
      <div className="hero3-stage">
        <h1 id="hero-title" className="hero3-word">
          Latte
        </h1>
        <Cup rate={rate} />
      </div>
      <a className="btn btn-accent btn-lg hero3-cta" href="#app">
        Launch Latte ↗
      </a>
      <p className="hero3-caption">Liquid vaults for ADA and native LP tokens on Cardano Preprod.</p>
    </section>
  );
}

/** A latte cup whose fill tracks the live lADA share price. */
function Cup({ rate }: { rate: number | null }) {
  const fill = rate === null ? 0.5 : Math.min(0.9, 0.42 + (rate - 1) * 1.6);
  const top = 150 - fill * 110;
  return (
    <svg viewBox="0 0 240 230" className="hero3-cup" aria-hidden="true">
      <defs>
        <clipPath id="cup-clip">
          <path d="M42 40h136l-12 132a26 26 0 0 1-26 24H80a26 26 0 0 1-26-24z" />
        </clipPath>
        <linearGradient id="coffee" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e9c39b" />
          <stop offset="0.2" stopColor="#c8875a" />
          <stop offset="1" stopColor="#6b3a1f" />
        </linearGradient>
      </defs>
      <g className="steam">
        <path d="M92 30c-8-10 8-16 0-28" />
        <path d="M120 26c-8-10 8-16 0-26" />
        <path d="M148 30c-8-10 8-16 0-28" />
      </g>
      <path className="cup-body" d="M42 40h136l-12 132a26 26 0 0 1-26 24H80a26 26 0 0 1-26-24z" />
      <g clipPath="url(#cup-clip)">
        <rect className="cup-liquid" x="30" y={top} width="180" height="200" fill="url(#coffee)" />
        <path
          className="cup-wave"
          d={`M0 ${top} q15 -6 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 v12 h-270z`}
        />
      </g>
      <path className="cup-outline" d="M42 40h136l-12 132a26 26 0 0 1-26 24H80a26 26 0 0 1-26-24z" />
      <path className="cup-outline" d="M176 70h14a24 24 0 0 1 0 48h-18" />
      <ellipse className="cup-saucer" cx="110" cy="208" rx="92" ry="10" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Replay: one card, one step at a time                                */
/* ------------------------------------------------------------------ */

type Step = { label: string; big: string; line: string; tx: string };

const T = PREPROD_DEPLOYMENT.adaTransactions;
const Z = PREPROD_DEPLOYMENT.composableZap;

// Derived directly from recorded Preprod transactions in deployments/preprod.json.
const STEPS: Step[] = [
  {
    label: "Deposit",
    big: "20 ADA → 20 lADA",
    line: "Deposit ADA and receive liquid share tokens back.",
    tx: T.depositTx,
  },
  {
    label: "Transfer",
    big: "10 lADA → Wallet B",
    line: "Shares move like any standard Cardano native token.",
    tx: T.transferTx,
  },
  {
    label: "Harvest",
    big: `1 lADA = ${formatSharePrice(PREPROD_DEPLOYMENT.adaSharePriceAfterHarvestScaled)} ADA`,
    line: "A +5 ADA strategist test harvest lifts every share's value.",
    tx: T.harvestTx,
  },
  {
    label: "Withdraw",
    big: "10 lADA → 12.22 ADA",
    line: "Burn shares anytime to claim principal plus yield.",
    tx: T.redeemTx,
  },
  {
    label: "Fees",
    big: "0.530625 ADA → treasury",
    line: "Accrued fees sweep to the configured Settings treasury.",
    tx: T.claimFeesTx,
  },
  {
    label: "Compose",
    big: "2 vaults · 1 transaction",
    line: `Deposit ${formatUnits(BigInt(Z.adaDepositLovelace), 6)} ADA + ${Z.lpDepositAmount} LP and mint a foreign receipt in one atomic tx.`,
    tx: Z.tx,
  },
];

const STEP_MS = 4000;

export function Replay() {
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const manualStopRef = useRef(false);
  const ref = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    const el = ref.current;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!el || calm || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        if (entry.isIntersecting && !manualStopRef.current) {
          setPlaying(true);
        } else {
          setPlaying(false);
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    const t = window.setTimeout(() => setI((n) => (n + 1) % STEPS.length), STEP_MS);
    return () => window.clearTimeout(t);
  }, [playing, i]);

  const step = STEPS[i]!;

  const selectStep = (nextIndex: number) => {
    manualStopRef.current = true;
    setPlaying(false);
    setI(nextIndex);
  };

  return (
    <section id="replay" ref={ref} className="replay3" aria-labelledby="replay-title">
      <h2 id="replay-title">See it work</h2>
      <p className="sub">Six real Preprod transactions. Select any step.</p>

      <div className="replay3-tabs" role="tablist" aria-label="Vault lifecycle steps">
        {STEPS.map((s, n) => (
          <button
            key={s.label}
            ref={(el) => {
              tabRefs.current[n] = el;
            }}
            type="button"
            role="tab"
            aria-selected={n === i}
            tabIndex={n === i ? 0 : -1}
            className={`replay3-tab ${n === i ? "is-active" : ""}`}
            onClick={() => selectStep(n)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                const dir = e.key === "ArrowRight" ? 1 : -1;
                const next = (n + dir + STEPS.length) % STEPS.length;
                selectStep(next);
                tabRefs.current[next]?.focus();
              }
            }}
          >
            {s.label}
            {n === i && playing && (
              <span key={i} className="replay3-bar" style={{ animationDuration: `${STEP_MS}ms` }} />
            )}
          </button>
        ))}
      </div>

      <div className="replay3-card" key={i}>
        <strong className="tabular">{step.big}</strong>
        <span>{step.line}</span>
        <a
          className="mono"
          href={cardanoscanTx(step.tx)}
          target="_blank"
          rel="noopener noreferrer"
        >
          View transaction {shortHash(step.tx, 6, 4)} ↗
        </a>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Features: short cards                                               */
/* ------------------------------------------------------------------ */

const FEATURES: { title: string; body: string; art: ReactNode }[] = [
  {
    title: "Any asset",
    body: "One contract runs the ADA and LP vaults.",
    art: (
      <svg viewBox="0 0 120 70">
        <rect className="a-line" x="10" y="44" width="100" height="14" rx="4" />
        <rect className="a-line a-accent" x="16" y="16" width="24" height="22" rx="4" />
        <rect className="a-line" x="48" y="16" width="24" height="22" rx="4" />
        <rect className="a-line" x="80" y="16" width="24" height="22" rx="4" />
      </svg>
    ),
  },
  {
    title: "Liquid shares",
    body: "lADA and lLP are normal Cardano tokens.",
    art: (
      <svg viewBox="0 0 120 70">
        <circle className="a-line" cx="24" cy="35" r="12" />
        <circle className="a-line" cx="96" cy="35" r="12" />
        <path className="a-line" strokeDasharray="4 4" d="M38 35h44" />
        <circle className="a-fill" cx="60" cy="35" r="4" />
      </svg>
    ),
  },
  {
    title: "Exits never pause",
    body: "Withdrawals work even when deposits are paused.",
    art: (
      <svg viewBox="0 0 120 70">
        <rect className="a-line" x="14" y="18" width="10" height="34" rx="2" />
        <rect className="a-line" x="30" y="18" width="10" height="34" rx="2" />
        <path className="a-line a-accent" d="M58 35h46m-10 -10l10 10l-10 10" />
      </svg>
    ),
  },
  {
    title: "Built on ContractsLibrary",
    body: "IOG's Settings and Smart Wallet run fees and treasury.",
    art: (
      <svg viewBox="0 0 120 70">
        <rect className="a-line a-accent" x="40" y="10" width="40" height="22" rx="4" />
        <path className="a-line" d="M60 32v10M30 42h60M30 42v8M90 42v8" />
        <rect className="a-line" x="14" y="50" width="32" height="14" rx="3" />
        <rect className="a-line" x="74" y="50" width="32" height="14" rx="3" />
      </svg>
    ),
  },
];

export function Features() {
  return (
    <section id="how" className="features3" aria-label="Features">
      {FEATURES.map((f) => (
        <article key={f.title} className="feature3">
          <div className="feature3-art" aria-hidden="true">
            {f.art}
          </div>
          <h3>{f.title}</h3>
          <p>{f.body}</p>
        </article>
      ))}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Footer                                                              */
/* ------------------------------------------------------------------ */

export function Footer() {
  return (
    <footer className="footer3">
      <span>Latte · Cardano Preprod · DevX Hackathon 2026</span>
      <nav aria-label="Footer">
        <a href="https://github.com/ibnweb3/ibnada-labs" target="_blank" rel="noopener noreferrer">
          GitHub ↗
        </a>
        <a
          href="https://github.com/ibnweb3/ibnada-labs/blob/master/spec/liquid_vault.md"
          target="_blank"
          rel="noopener noreferrer"
        >
          Spec ↗
        </a>
      </nav>
    </footer>
  );
}

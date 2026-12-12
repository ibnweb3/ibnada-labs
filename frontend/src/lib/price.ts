import { formatUnits } from "./format.js";

export type CurrencyMode = "ADA" | "USD";

export type PriceFeed = {
  usdPerAda: number;
  source: string;
  fetchedAt: number;
};

export async function fetchAdaUsdPrice(): Promise<PriceFeed | null> {
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd",
      { signal: AbortSignal.timeout(5000) },
    );
    if (res.ok) {
      const json = (await res.json()) as { cardano?: { usd?: unknown } };
      const usd = Number(json?.cardano?.usd);
      if (Number.isFinite(usd) && usd > 0) {
        return { usdPerAda: usd, source: "CoinGecko", fetchedAt: Date.now() };
      }
    }
  } catch {
    // try fallback source
  }

  try {
    const res = await fetch("https://api.coincap.io/v2/assets/cardano", {
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: { priceUsd?: unknown } };
      const usd = Number(json?.data?.priceUsd);
      if (Number.isFinite(usd) && usd > 0) {
        return { usdPerAda: usd, source: "CoinCap", fetchedAt: Date.now() };
      }
    }
  } catch {
    // both unreachable
  }

  return null;
}

export function formatUsdFromLovelace(lovelace: bigint, usdPerAda: number): string {
  const ada = Number(lovelace) / 1_000_000;
  const usd = ada * usdPerAda;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Math.abs(usd) < 1 ? 4 : 2,
    maximumFractionDigits: Math.abs(usd) < 1 ? 4 : 2,
  }).format(usd);
}

export function formatAdaOrUsd(
  lovelace: bigint,
  currency: CurrencyMode,
  price: PriceFeed | null,
): string {
  if (currency === "USD" && price !== null) {
    return formatUsdFromLovelace(lovelace, price.usdPerAda);
  }
  return `${formatUnits(lovelace, 6)} ADA`;
}

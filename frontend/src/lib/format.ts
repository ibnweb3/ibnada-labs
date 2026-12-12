export function formatUnits(
  amount: bigint,
  decimals: number,
  maxFractionDigits = Math.min(decimals, 6),
): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  if (decimals === 0) {
    return `${negative ? "-" : ""}${abs.toLocaleString("en-US")}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const rem = abs % factor;
  const padded = rem.toString().padStart(decimals, "0").slice(0, maxFractionDigits);
  const trimmed = padded.replace(/0+$/, "");
  const wholeStr = whole.toLocaleString("en-US");
  return trimmed ? `${negative ? "-" : ""}${wholeStr}.${trimmed}` : `${negative ? "-" : ""}${wholeStr}`;
}

export function parseUnits(input: string, decimals: number): bigint | null {
  const clean = input.trim();
  if (!clean || !/^\d+(\.\d+)?$/.test(clean)) return null;
  const [wholePart, fracPart = ""] = clean.split(".");
  if (fracPart.length > decimals) return null;
  const paddedFrac = fracPart.padEnd(decimals, "0");
  return BigInt(wholePart!) * 10n ** BigInt(decimals) + BigInt(paddedFrac || "0");
}

export function formatSharePrice(scaled: bigint): string {
  return formatUnits(scaled, 6, 6);
}

export function formatBps(bps: bigint): string {
  const pct = Number(bps) / 100;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(2)}%`;
}

export function shortHash(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

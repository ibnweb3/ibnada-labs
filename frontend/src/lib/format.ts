export function formatUnits(
  amount: bigint,
  decimals: number,
  maxFractionDigits = Math.min(decimals, 6),
): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  if (decimals === 0) {
    return `${negative && abs > 0n ? "-" : ""}${abs.toLocaleString("en-US")}`;
  }
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const rem = abs % factor;
  const padded = rem.toString().padStart(decimals, "0").slice(0, maxFractionDigits);
  const trimmed = padded.replace(/0+$/, "");
  const wholeStr = whole.toLocaleString("en-US");
  const sign = negative && (whole > 0n || trimmed.length > 0) ? "-" : "";
  return trimmed ? `${sign}${wholeStr}.${trimmed}` : `${sign}${wholeStr}`;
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

function extractRawError(err: unknown): { code?: number; message: string } {
  if (typeof err === "string") return { message: err };
  if (err instanceof Error) return { message: err.message };
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    const code = typeof obj.code === "number" ? obj.code : undefined;
    if (typeof obj.info === "string" && obj.info.trim()) return { code, message: obj.info };
    if (typeof obj.message === "string" && obj.message.trim()) return { code, message: obj.message };
    if (obj.data && typeof obj.data === "object") {
      const data = obj.data as Record<string, unknown>;
      if (typeof data.message === "string" && data.message.trim()) {
        return { code, message: data.message };
      }
    }
    try {
      const json = JSON.stringify(obj);
      if (json && json !== "{}") return { code, message: json };
    } catch {
      // ignore circular structures
    }
  }
  return { message: "Unexpected error. Please try again." };
}

/**
 * Normalizes CIP-30 wallet objects, MeshJS errors, and RPC failures into
 * clear consumer-facing copy without ever rendering `[object Object]`.
 */
export function formatError(err: unknown, context: "tx" | "connect" | "rpc" = "tx"): string {
  const { code, message } = extractRawError(err);
  const raw = message.trim();

  if (code === 2 || /declined|rejected|user cancel|cancelled|canceled/i.test(raw)) {
    return context === "connect"
      ? "Wallet connection cancelled."
      : "Transaction cancelled in wallet.";
  }
  if (/collateral/i.test(raw)) {
    return "Set collateral in your Cardano wallet settings, then try again.";
  }
  if (/insufficient|not enough|utxo balance|value not conserved/i.test(raw)) {
    return "Not enough funds in your wallet to cover this amount plus Cardano network fees.";
  }
  if (/utxo.*spent|already been spent|BadInputsUTxO/i.test(raw)) {
    return "The vault just updated in another block. Click Refresh and try again.";
  }

  const cleaned = raw.replace(/\s+/g, " ");
  if (cleaned.length > 220) {
    return `${cleaned.slice(0, 217)}…`;
  }
  return cleaned || "Unexpected error. Please try again.";
}

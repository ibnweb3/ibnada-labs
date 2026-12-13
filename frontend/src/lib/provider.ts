import {
  BlockfrostProvider,
  type IFetcher,
  type ISubmitter,
  KoiosProvider,
  type UTxO,
} from "@meshsdk/core";
import {
  decodeVaultSettings,
  findSettingsUtxo,
  sharePriceScaled,
  type VaultDatum,
  vaultDatumFromUtxo,
  type VaultSettingsParams,
} from "ibnada-labs-off-chain";

import { PREPROD_DEPLOYMENT, type VaultDescriptor } from "./deployments.js";

export type ProviderKind = "koios" | "demeter" | "blockfrost";

export type ProviderSettings = {
  kind: ProviderKind;
  apiKey: string;
};

export type ChainProvider = IFetcher & ISubmitter;

const STORAGE_KEY = "latte.provider.v1";

export function loadProviderSettings(): ProviderSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProviderSettings>;
      if (
        parsed.kind === "koios" ||
        parsed.kind === "demeter" ||
        parsed.kind === "blockfrost"
      ) {
        return { kind: parsed.kind, apiKey: parsed.apiKey ?? "" };
      }
    }
  } catch {
    // ignore storage failures
  }

  const demeterKey = (import.meta.env.VITE_DEMETER_API_KEY ?? "").trim();
  if (demeterKey) return { kind: "demeter", apiKey: demeterKey };

  const blockfrostKey = (import.meta.env.VITE_BLOCKFROST_API_KEY ?? "").trim();
  if (blockfrostKey) return { kind: "blockfrost", apiKey: blockfrostKey };

  const koiosKey = (import.meta.env.VITE_KOIOS_API_KEY ?? "").trim();
  const preferred = (import.meta.env.VITE_PROVIDER ?? "koios").trim();
  if (preferred === "demeter" || preferred === "blockfrost") {
    return { kind: preferred, apiKey: "" };
  }
  return { kind: "koios", apiKey: koiosKey };
}

export function saveProviderSettings(next: ProviderSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures
  }
}

export function createChainProvider(settings: ProviderSettings): ChainProvider {
  const key = settings.apiKey.trim();
  if (settings.kind === "demeter") {
    if (!key) {
      throw new Error("Demeter provider requires a DEMETER API key.");
    }
    return new BlockfrostProvider(
      `https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`,
    );
  }
  if (settings.kind === "blockfrost") {
    if (!key) {
      throw new Error("Blockfrost provider requires a Blockfrost Preprod project ID.");
    }
    return new BlockfrostProvider(key);
  }
  // Route browser traffic through a same-origin /koios-api proxy so Koios
  // Preprod never triggers CORS blocks: Vite serves it locally
  // (vite.config.ts), a Pages Function serves it when hosted
  // (functions/koios-api).
  if (typeof window !== "undefined") {
    const proxyBase = `${window.location.origin}/koios-api`;
    return key
      ? new (KoiosProvider as unknown as new (baseUrl: string, token: string) => KoiosProvider)(
          proxyBase,
          key,
        )
      : new KoiosProvider(proxyBase);
  }
  return key ? new KoiosProvider("preprod", key) : new KoiosProvider("preprod");
}

export type LiveVaultState = {
  descriptor: VaultDescriptor;
  utxo: UTxO;
  datum: VaultDatum;
  utxoLovelace: bigint;
  sharePriceScaled: bigint;
};

export type ProtocolSnapshot = {
  fetchedAt: number;
  settingsUtxo: UTxO;
  settings: VaultSettingsParams;
  smartWalletLovelace: bigint;
  smartWalletUtxos: number;
  vaults: Record<"ada" | "lp", LiveVaultState>;
};

const RPC_EMPTY_ERR =
  "Could not read UTxOs from Preprod RPC (public Koios may be rate-limiting). Try again or switch to Demeter/Blockfrost in the Preprod menu.";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sumLovelace(utxos: UTxO[]): bigint {
  let total = 0n;
  for (const u of utxos) {
    for (const a of u.output.amount) {
      if (a.unit === "lovelace") total += BigInt(a.quantity);
    }
  }
  return total;
}

async function withRetry<T>(fn: () => Promise<T>, retries = 3, delayMs = 700): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < retries) {
        await sleep(delayMs * (i + 1));
      }
    }
  }
  throw lastErr;
}

async function fetchLiveVault(
  provider: ChainProvider,
  descriptor: VaultDescriptor,
): Promise<LiveVaultState> {
  // KoiosProvider.fetchAddressUTxOs swallows network/CORS/429 errors into [],
  // so validate non-empty plutusData inside withRetry to actually trigger retries.
  const utxo = await withRetry(async () => {
    const utxos = await provider.fetchAddressUTxOs(
      descriptor.scriptAddress,
      descriptor.vaultNftUnit,
    );
    const found = utxos.find((u) => u.output.plutusData !== undefined);
    if (!found) {
      throw new Error(RPC_EMPTY_ERR);
    }
    return found;
  });
  const datum = vaultDatumFromUtxo(utxo);
  const utxoLovelace = sumLovelace([utxo]);
  return {
    descriptor,
    utxo,
    datum,
    utxoLovelace,
    sharePriceScaled: sharePriceScaled(datum.accountedAssets, datum.totalShares),
  };
}

export async function fetchProtocolSnapshot(
  provider: ChainProvider,
): Promise<ProtocolSnapshot> {
  const settingsRef = PREPROD_DEPLOYMENT.settings;
  // Query sequentially with gentle pacing so public Koios Preprod never
  // rate-limits a parallel burst and drops CORS headers.
  const settingsUtxo = await withRetry(async () => {
    const found = await findSettingsUtxo(provider, settingsRef);
    if (!found || !found.output.plutusData) {
      throw new Error(RPC_EMPTY_ERR);
    }
    return found;
  });
  await sleep(350);

  let smartWalletUtxos: UTxO[] = [];
  try {
    smartWalletUtxos = await withRetry(
      async () => {
        const utxos = await provider.fetchAddressUTxOs(
          PREPROD_DEPLOYMENT.smartWalletTreasury.address,
        );
        if (utxos.length === 0) {
          throw new Error(RPC_EMPTY_ERR);
        }
        return utxos;
      },
      1,
      500,
    );
  } catch {
    smartWalletUtxos = [];
  }
  await sleep(350);

  const adaVault = await fetchLiveVault(provider, PREPROD_DEPLOYMENT.vaults[0]!);
  await sleep(350);

  const lpVault = await fetchLiveVault(provider, PREPROD_DEPLOYMENT.vaults[1]!);

  const decoded = decodeVaultSettings(settingsUtxo.output.plutusData!, 0);

  return {
    fetchedAt: Date.now(),
    settingsUtxo,
    settings: decoded.state.current,
    smartWalletLovelace: sumLovelace(smartWalletUtxos),
    smartWalletUtxos: smartWalletUtxos.length,
    vaults: {
      ada: adaVault,
      lp: lpVault,
    },
  };
}

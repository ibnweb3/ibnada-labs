import {
  applyParamsToScript,
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  output,
  type PartEntry,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  addressToData,
  authorizationParts,
  type Credential,
  credentialToData,
  type ScriptAuthorizer,
  vestedQuantity,
  type VestingDatum,
  vestingDatumToData,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import { findValidator, LANGUAGE_VERSION } from "./contract.js";

// Latte's subscription tab, off-chain side. See ../../spec/tab.md.
//
// A tab is a contracts-library linear vesting UTxO (same datum, same encoders)
// at the `tab` validator: the subscriber locks the plan price in ada and it
// streams to Latte over the plan period. Latte draws what has streamed; the
// subscriber can close at any time and gets back the part that has not.
//
// Every builder returns Mesh `PartEntry[]`; build them with a `TxBuilder`:
//   const built = await builder.build(closeTabParts({ ... }), { payer });
// This module has no Node-only imports, so a browser frontend can use it.

/** One day in POSIX milliseconds. */
export const DAY_MS = 86_400_000;

/** Floor for any ada output this module creates (min-UTxO safety margin). */
export const MIN_UTXO_LOVELACE = 1_500_000n;

/** The redeemers. Same encoding as the library's `Claim` / `Cancel`. */
export const drawRedeemer = (): Data => mConStr0([]);
export const closeRedeemer = (): Data => mConStr1([]);

/** One deployment of the tab validator: Latte's credential and payout address. */
export type TabConfig = {
  /** Latte's credential (must sign draws; the datum's `beneficiary`). */
  operator: Credential;
  /** Bech32 address that receives Latte's share when a tab is closed. */
  payoutAddress: string;
  /** 0 for test networks (preprod, devnet), 1 for mainnet. */
  networkId?: number;
};

export type TabScript = {
  /** Parameterised script, in the form Mesh's `spend.plutus` takes. */
  code: string;
  version: typeof LANGUAGE_VERSION;
  /** Script hash (hex). */
  hash: string;
  /** Bech32 address every tab of this deployment lives at. */
  address: string;
};

/** The unparameterised `tab` validator from the bundled blueprint. */
export function tabCompiledCode(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Run `just build` at the project root first.",
    );
  }
  return findValidator(bundledBlueprint, "tab.spend");
}

/** Apply (operator, payout) to the tab validator. Pure: no network access. */
export function tabScript(config: TabConfig): TabScript {
  const code = applyParamsToScript(tabCompiledCode(), [
    credentialToData(config.operator),
    addressToData(config.payoutAddress),
  ]);
  const script = { code, version: LANGUAGE_VERSION };
  return {
    ...script,
    hash: resolveScriptHash(code, LANGUAGE_VERSION),
    address: serializePlutusScript(script, undefined, config.networkId ?? 0)
      .address,
  };
}

export type NewTab = {
  /** Latte's credential: becomes the datum's `beneficiary`. */
  operator: Credential;
  /** The subscriber: becomes the datum's `locker`, the only one who can close. */
  subscriber: Credential;
  /** Plan price in lovelace: the whole amount that streams to Latte. */
  totalLovelace: bigint;
  /** When streaming starts (POSIX ms). */
  startTime: number;
  /** Plan period in ms (e.g. 30 * DAY_MS). */
  periodMs: number;
};

/**
 * The vesting datum for a new tab. `recoveryTime` is unused by the tab
 * validator; it is set one day after the end so the datum stays a valid
 * library vesting datum (`end < recovery`).
 */
export function tabDatum(t: NewTab): VestingDatum {
  if (t.totalLovelace < MIN_UTXO_LOVELACE) {
    throw new Error(
      `A tab must hold at least ${MIN_UTXO_LOVELACE} lovelace (min-UTxO).`,
    );
  }
  if (!Number.isSafeInteger(t.periodMs) || t.periodMs <= 0) {
    throw new Error("periodMs must be a positive whole number of milliseconds.");
  }
  const endTime = t.startTime + t.periodMs;
  return {
    beneficiary: t.operator,
    locker: t.subscriber,
    vesting: [{ policyId: "", assetName: "", total: t.totalLovelace }],
    startTime: t.startTime,
    endTime,
    recoveryTime: endTime + DAY_MS,
  };
}

/** The tab's ada total. Throws unless the bundle is exactly one lovelace entry. */
export function tabTotal(datum: VestingDatum): bigint {
  const [asset, ...rest] = datum.vesting;
  if (
    asset === undefined ||
    rest.length > 0 ||
    asset.policyId !== "" ||
    asset.assetName !== "" ||
    asset.total < 0n
  ) {
    throw new Error("Not a tab: the bundle must be a single lovelace entry.");
  }
  return asset.total;
}

/** Lovelace that has not streamed to Latte yet at `now`. */
export function stillLocked(datum: VestingDatum, now: number): bigint {
  const total = tabTotal(datum);
  return total - vestedQuantity(total, datum.startTime, datum.endTime, now);
}

/**
 * Lovelace Latte is owed if the tab (holding `heldLovelace`) closes at `now`.
 * Mirrors `owed_on_close` in on-chain/validators/tab.ak. Never negative.
 */
export function owedOnClose(
  datum: VestingDatum,
  heldLovelace: bigint,
  now: number,
): bigint {
  const owed = heldLovelace - stillLocked(datum, now);
  return owed > 0n ? owed : 0n;
}

function lovelaceOf(utxo: UTxO): bigint {
  const entry = utxo.output.amount.find((a) => a.unit === "lovelace");
  return entry ? BigInt(entry.quantity) : 0n;
}

/** Open a tab: send the plan price to the tab address with the inline datum. */
export function openTabParts(script: TabScript, datum: VestingDatum): PartEntry[] {
  const total = tabTotal(datum);
  if (!(datum.startTime < datum.endTime && datum.endTime < datum.recoveryTime)) {
    throw new Error("Invalid schedule: require startTime < endTime < recoveryTime.");
  }
  return [
    output({
      address: script.address,
      value: { lovelace: total },
      datum: { type: "inline", data: vestingDatumToData(datum) },
      label: "tab",
    }),
  ];
}

export type DrawParams = {
  script: TabScript;
  tabUtxo: UTxO;
  datum: VestingDatum;
  /** POSIX ms the draw is valid from: the on-chain "now". */
  validFrom: number;
};

/**
 * Draw: Latte takes what has streamed by `validFrom`, leaving the rest in a
 * continuing tab output (unless the tab has fully streamed). Latte's key is a
 * required signer; the drawn ada goes to the payer's change.
 */
export function drawTabParts(p: DrawParams): PartEntry[] {
  const remaining = stillLocked(p.datum, p.validFrom);
  return [
    spend.plutus({
      utxo: p.tabUtxo,
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: drawRedeemer() },
      label: "tab",
    }),
    remaining > 0n &&
      output({
        address: p.tabUtxo.output.address,
        value: {
          lovelace: remaining > MIN_UTXO_LOVELACE ? remaining : MIN_UTXO_LOVELACE,
        },
        datum: { type: "inline", data: vestingDatumToData(p.datum) },
        label: "tab",
      }),
    authorizationParts(p.datum.beneficiary, undefined),
    validity({ from: p.validFrom }),
  ].filter(Boolean) as PartEntry[];
}

export type CloseParams = {
  script: TabScript;
  /** Must match the deployment's `payout` parameter. */
  payoutAddress: string;
  tabUtxo: UTxO;
  datum: VestingDatum;
  /**
   * POSIX ms the close is valid until. The script reads its upper bound as
   * "now"; Mesh rounds that bound down to a slot, so the share computed here
   * at `validUntil` is never less than what the script asks for.
   */
  validUntil: number;
  /** Only for a script subscriber: how to invoke its approving script. */
  authorizer?: ScriptAuthorizer;
};

/**
 * Close: the subscriber ends the tab. Latte's share goes to the payout address,
 * tagged with this tab's output reference; the rest goes to the payer's change.
 */
export function closeTabParts(p: CloseParams): PartEntry[] {
  const owed = owedOnClose(p.datum, lovelaceOf(p.tabUtxo), p.validUntil);
  const tag = mConStr0([p.tabUtxo.input.txHash, p.tabUtxo.input.outputIndex]);
  return [
    spend.plutus({
      utxo: p.tabUtxo,
      script: { code: p.script.code, version: p.script.version },
      redeemer: { data: closeRedeemer() },
      label: "tab",
    }),
    owed > 0n &&
      output({
        address: p.payoutAddress,
        // If the share is below min-UTxO, the subscriber tops it up.
        value: { lovelace: owed > MIN_UTXO_LOVELACE ? owed : MIN_UTXO_LOVELACE },
        datum: { type: "inline", data: tag },
        label: "latteShare",
      }),
    authorizationParts(p.datum.locker, p.authorizer),
    validity({ until: p.validUntil }),
  ].filter(Boolean) as PartEntry[];
}

// ------------------------------------------------------------ reading tabs

type DatumJson =
  | { constructor: number | bigint; fields: DatumJson[] }
  | { bytes: string }
  | { int: number | bigint }
  | { list: DatumJson[] }
  | { map: { k: DatumJson; v: DatumJson }[] };

function constr(d: DatumJson, what: string): { tag: number; fields: DatumJson[] } {
  // Test for `fields`: every JS object inherits a `constructor` property.
  if (!("fields" in d)) throw new Error(`Malformed tab datum: ${what} is not a constructor.`);
  return { tag: Number(d.constructor), fields: d.fields };
}

function bytes(d: DatumJson, what: string): string {
  if (!("bytes" in d)) throw new Error(`Malformed tab datum: ${what} is not bytes.`);
  return d.bytes;
}

function int(d: DatumJson, what: string): bigint {
  if (!("int" in d)) throw new Error(`Malformed tab datum: ${what} is not an integer.`);
  return BigInt(d.int);
}

function credential(d: DatumJson, what: string): Credential {
  const c = constr(d, what);
  const hash = bytes(c.fields[0], what);
  if (c.tag === 0) return { kind: "key", hash };
  if (c.tag === 1) return { kind: "script", hash };
  throw new Error(`Malformed tab datum: ${what} has an unknown credential tag.`);
}

/** Decode a tab UTxO's inline datum into the library's `VestingDatum`. */
export function tabDatumFromUtxo(utxo: UTxO): VestingDatum {
  if (!utxo.output.plutusData) {
    throw new Error("Not a tab: the UTxO has no inline datum.");
  }
  const d = constr(deserializeDatum(utxo.output.plutusData) as DatumJson, "the datum");
  if (d.tag !== 0 || d.fields.length !== 6) {
    throw new Error("Malformed tab datum: expected the 6-field vesting datum.");
  }
  const bundle = d.fields[2];
  if (!("list" in bundle)) throw new Error("Malformed tab datum: vesting is not a list.");
  return {
    beneficiary: credential(d.fields[0], "beneficiary"),
    locker: credential(d.fields[1], "locker"),
    vesting: bundle.list.map((entry) => {
      const a = constr(entry, "a vesting entry");
      return {
        policyId: bytes(a.fields[0], "policy id"),
        assetName: bytes(a.fields[1], "asset name"),
        total: int(a.fields[2], "total"),
      };
    }),
    startTime: Number(int(d.fields[3], "start_time")),
    endTime: Number(int(d.fields[4], "end_time")),
    recoveryTime: Number(int(d.fields[5], "recovery_time")),
  };
}

export type CreditTerms = {
  operator: Credential;
  /** The plan price the tab must stream. */
  priceLovelace: bigint;
  /** The plan period the tab must stream over. */
  periodMs: number;
  /** Current time (POSIX ms). */
  now: number;
  /** How far `startTime` may be from `now` when the tab is first seen. */
  maxStartSkewMs: number;
};

/**
 * Why Latte should NOT give credit for this tab (empty list = fine). The chain
 * does not check a lock, so anyone can put a UTxO at the tab address; Latte
 * only honours tabs that match a plan exactly. See spec/tab.md.
 */
export function creditProblems(
  datum: VestingDatum,
  heldLovelace: bigint,
  terms: CreditTerms,
): string[] {
  const problems: string[] = [];
  const sameCredential = (a: Credential, b: Credential) =>
    a.kind === b.kind && a.hash === b.hash;
  if (!sameCredential(datum.beneficiary, terms.operator)) {
    problems.push("the tab does not pay Latte");
  }
  let total: bigint | undefined;
  try {
    total = tabTotal(datum);
  } catch (e) {
    problems.push((e as Error).message);
  }
  if (total !== undefined && total !== terms.priceLovelace) {
    problems.push(`the tab holds ${total} lovelace, the plan costs ${terms.priceLovelace}`);
  }
  if (datum.endTime - datum.startTime !== terms.periodMs) {
    problems.push("the tab's period does not match the plan");
  }
  if (Math.abs(datum.startTime - terms.now) > terms.maxStartSkewMs) {
    problems.push("the tab does not start now");
  }
  if (total !== undefined && heldLovelace < total) {
    problems.push("the tab UTxO holds less than its total");
  }
  return problems;
}

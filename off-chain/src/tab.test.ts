import { serializeData, type UTxO } from "@meshsdk/core";
import { vestingDatumToData, type Credential } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import {
  closeTabParts,
  creditProblems,
  DAY_MS,
  drawTabParts,
  MIN_UTXO_LOVELACE,
  openTabParts,
  owedOnClose,
  stillLocked,
  tabDatum,
  tabDatumFromUtxo,
  tabScript,
  tabTotal,
} from "./tab.js";

// Pure tests: no wallet, no network. The tab's on-chain behaviour is tested in
// on-chain/validators/tab.ak; these check the off-chain side agrees with it.

const bundled = hasBundledBlueprint();

const operator: Credential = {
  kind: "key",
  hash: "0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a",
};
const subscriber: Credential = {
  kind: "key",
  hash: "5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b5b",
};
// A preprod enterprise address (key hash 0a0a…), used as Latte's payout.
const payoutAddress =
  "addr_test1vq9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2lvzys";

// The same schedule as the on-chain tests, scaled to ADA: 100 ADA over
// [1000, 2000] ms.
const datum = {
  beneficiary: operator,
  locker: subscriber,
  vesting: [{ policyId: "", assetName: "", total: 100_000_000n }],
  startTime: 1000,
  endTime: 2000,
  recoveryTime: 3000,
};

// Any script address works for the maths and decoding tests; the parts tests
// pass the real tab address, since Mesh checks which script locks a UTxO.
const SOME_SCRIPT_ADDRESS =
  "addr_test1wpa857n60fa857n60fa857n60fa857n60fa857n60fa857sd2gdtd";

function tabUtxo(lovelace: bigint, address = SOME_SCRIPT_ADDRESS): UTxO {
  return {
    input: {
      txHash: "11".repeat(32),
      outputIndex: 0,
    },
    output: {
      address,
      amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
      plutusData: serializeData(vestingDatumToData(datum)),
    },
  };
}

describe("tab maths (mirrors on-chain owed_on_close)", () => {
  it("owes nothing before the tab starts", () => {
    expect(owedOnClose(datum, 100_000_000n, 900)).toBe(0n);
  });

  it("owes half at the midpoint", () => {
    expect(owedOnClose(datum, 100_000_000n, 1500)).toBe(50_000_000n);
  });

  it("owes only the new part after a draw", () => {
    // Latte drew 50 ADA at 1500; at 1750, 25 ADA more has streamed.
    expect(owedOnClose(datum, 50_000_000n, 1750)).toBe(25_000_000n);
  });

  it("owes everything left after the end", () => {
    expect(owedOnClose(datum, 100_000_000n, 2500)).toBe(100_000_000n);
    expect(stillLocked(datum, 2500)).toBe(0n);
  });

  it("never goes down as time passes", () => {
    let previous = 0n;
    for (let t = 0; t <= 3000; t += 7) {
      const owed = owedOnClose(datum, 100_000_000n, t);
      expect(owed).toBeGreaterThanOrEqual(previous);
      previous = owed;
    }
  });

  it("rejects bundles that are not a single lovelace entry", () => {
    expect(() =>
      tabTotal({
        ...datum,
        vesting: [{ policyId: "3e".repeat(28), assetName: "", total: 1n }],
      }),
    ).toThrow(/single lovelace entry/);
  });
});

describe("tab datum", () => {
  it("builds a library-valid schedule", () => {
    const d = tabDatum({
      operator,
      subscriber,
      totalLovelace: 20_000_000n,
      startTime: 1_000,
      periodMs: 30 * DAY_MS,
    });
    expect(d.beneficiary).toEqual(operator);
    expect(d.locker).toEqual(subscriber);
    expect(d.endTime - d.startTime).toBe(30 * DAY_MS);
    expect(d.recoveryTime).toBeGreaterThan(d.endTime);
  });

  it("refuses a tab below min-UTxO", () => {
    expect(() =>
      tabDatum({
        operator,
        subscriber,
        totalLovelace: MIN_UTXO_LOVELACE - 1n,
        startTime: 0,
        periodMs: DAY_MS,
      }),
    ).toThrow(/at least/);
  });

  it("round-trips through the on-chain encoding", () => {
    expect(tabDatumFromUtxo(tabUtxo(100_000_000n))).toEqual(datum);
  });

  it("refuses a UTxO with no datum", () => {
    const u = tabUtxo(1n);
    delete u.output.plutusData;
    expect(() => tabDatumFromUtxo(u)).toThrow(/no inline datum/);
  });
});

describe("credit checks", () => {
  const terms = {
    operator,
    priceLovelace: 100_000_000n,
    periodMs: 1000,
    now: 1000,
    maxStartSkewMs: 600_000,
  };

  it("accepts a tab that matches the plan", () => {
    expect(creditProblems(datum, 100_000_000n, terms)).toEqual([]);
  });

  it("flags a tab that pays someone else", () => {
    expect(
      creditProblems({ ...datum, beneficiary: subscriber }, 100_000_000n, terms),
    ).toContain("the tab does not pay Latte");
  });

  it("flags a cheap tab, a short period, a stale start and an underfunded UTxO", () => {
    const problems = creditProblems(
      { ...datum, endTime: 1500 },
      1n,
      { ...terms, priceLovelace: 200_000_000n, now: 10_000_000 },
    );
    expect(problems).toHaveLength(4);
  });
});

describe.runIf(bundled)("tab script and parts", () => {
  const config = { operator, payoutAddress, networkId: 0 };

  it("derives a preprod script address and a 28-byte hash", () => {
    const script = tabScript(config);
    expect(script.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(script.address.startsWith("addr_test1w")).toBe(true);
  });

  it("gives each operator its own tab address", () => {
    const other = tabScript({ ...config, operator: subscriber });
    expect(other.address).not.toBe(tabScript(config).address);
  });

  it("opens a tab with one output", () => {
    expect(openTabParts(tabScript(config), datum)).toHaveLength(1);
  });

  it("leaves a continuing output on a partial draw, none after the end", () => {
    const script = tabScript(config);
    const utxo = tabUtxo(100_000_000n, script.address);
    // spend + continuation + signer + validity
    expect(drawTabParts({ script, tabUtxo: utxo, datum, validFrom: 1500 })).toHaveLength(4);
    expect(drawTabParts({ script, tabUtxo: utxo, datum, validFrom: 2000 })).toHaveLength(3);
  });

  it("pays Latte on a midway close and skips the payout before the start", () => {
    const script = tabScript(config);
    const base = { script, payoutAddress, tabUtxo: tabUtxo(100_000_000n, script.address), datum };
    // spend + payout + signer + validity
    expect(closeTabParts({ ...base, validUntil: 1500 })).toHaveLength(4);
    expect(closeTabParts({ ...base, validUntil: 900 })).toHaveLength(3);
  });
});

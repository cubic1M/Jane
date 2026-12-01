import { describe, expect, it } from "vitest";
import { givesFeeBack } from "@/planning/bank-fees";
import { refundSubject } from "@/planning/fee-credits";
import { EXTRA_NAMES, INCOME, MUST_NET, OTHER_REFUNDS } from "./__fixtures__/fee-credit-names";
import { LOST, GAINED } from "./__fixtures__/fee-narrowing-lists";
import { narrowingLosses, wideningGains } from "./narrowing-check";

// The narrowing and widening checks (src/traps/narrowing-check.ts) for "is this money in a bank fee given
// back", against the pattern LIVE in production (192ff5a): every line the live pattern read as a fee given
// back that this one does not is on LOST with its reason, and every line this one reads and the live one did
// not is on GAINED with its reason. The live reading was the words alone for a line with no category (a
// linked bank's reversal), and any line in a bank-fee category (Jane's own rule files "FEE REFUND" money in
// under other bank fees). Here the new reading is the class gate AND "names no school, shop or gym as what it
// refunds" (a fee line's own words are then the only thing that can let such a line cancel; see
// src/planning/fee-matching3.test.ts).
const LIVE_WORDS =
  /\b(fee|overdraft|od)\b.*\b(refund|reversal|reversed|credit|rebate|waived|adjustment)\b|\b(refund|reversal|courtesy credit|rebate|waiver)\b.*\bfee\b/i;

const NAMES: readonly string[] = [
  ...MUST_NET.flatMap(([, , credits]) => credits),
  ...INCOME,
  ...OTHER_REFUNDS,
  ...EXTRA_NAMES,
];

// Without a category (a linked bank's reversal) and under other bank fees (Jane's own rule).
const LIVE: Record<string, (n: string) => boolean> = {
  "no category": (n) => LIVE_WORDS.test(n),
  "other bank fees": () => true,
};
const NEW = (pfc: string | null) => (n: string) =>
  givesFeeBack({ description: n, amountCents: -3_400, pfc }) && refundSubject(n).length === 0;

describe("narrowing and widening against the live reading of a fee given back", () => {
  for (const [name, pfc] of [
    ["no category", null],
    ["other bank fees", "BANK_FEES_OTHER_BANK_FEES"],
  ] as const) {
    it(`${name}: every line live read as a fee given back is still one, unless listed`, () => {
      expect(narrowingLosses(LIVE[name]!, NEW(pfc), NAMES, LOST[name])).toEqual([]);
    });
    it(`${name}: every line this reads and live did not is on the must-fire list`, () => {
      expect(wideningGains(LIVE[name]!, NEW(pfc), NAMES, GAINED[name])).toEqual([]);
    });
    it(`${name}: every listed loss or gain is real (no stale entries)`, () => {
      for (const n of Object.keys(LOST[name]!))
        expect(narrowingLosses(LIVE[name]!, NEW(pfc), [n]), n).toEqual([n]);
      for (const n of Object.keys(GAINED[name]!))
        expect(wideningGains(LIVE[name]!, NEW(pfc), [n]), n).toEqual([n]);
    });
  }

  it("the bank's own refunds in MUST_NET are all still read as fees given back", () => {
    for (const [, , credits] of MUST_NET)
      for (const n of credits) {
        // A linked bank's line with no category: the words must say it (the harder case).
        expect(NEW(null)(n) || refundSubject(n).length > 0, n).toBe(true);
        expect(givesFeeBack({ description: n, amountCents: -100, pfc: null }), n).toBe(true);
      }
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { FindingType } from "@/generated/prisma/client";
import { detect } from "@/detection/detect";
import type { Candidate, DetectionInput } from "@/detection/types";
import { FINDING_TRAPS } from "./__fixtures__/finding-traps";
import { evidenceIds, shiftMonths, withUnrelatedCharges } from "./__fixtures__/change";

// Gate 3 of the findings gates: change tests, generic over every card type. For every trap person
// of every Finding type (the ones it fires for and the near-misses):
//   1. take away the transactions a card rests on, and the card goes;
//   2. add charges at shops nobody's cards are about, and no card of the type appears that was not
//      there (spending that recurs nowhere makes no subscription, rise, trial, fee or double charge);
//   3. move every date by whole months, and the same cards are there (no card reads the clock);
//   4. the same person at 3pm and at 7pm Pacific, either side of UTC midnight, has the same cards.

const TYPES = Object.values(FindingType) as FindingType[];
const idOf = (c: Pick<Candidate, "type" | "key">) => `${c.type}|${c.key}`;
const idsOf = (data: DetectionInput) => detect(data).map(idOf).sort();

// A card with no transaction behind it: its evidence is a balance and the bills ahead.
const NO_TRANSACTION_EVIDENCE: readonly FindingType[] = ["idle_cash", "low_balance_risk"];

afterEach(() => vi.useRealTimers());

const everyone = TYPES.flatMap((type) =>
  [...FINDING_TRAPS[type].fires, ...FINDING_TRAPS[type].silent].map((t) => ({ type, ...t })),
);

describe("taking away a card's evidence takes the card away", () => {
  for (const type of TYPES.filter((t) => !NO_TRANSACTION_EVIDENCE.includes(t))) {
    for (const t of FINDING_TRAPS[type].fires) {
      it(`${type}: ${t.name}`, () => {
        const cards = detect(t.data).filter((c) => c.type === type);
        expect(cards.length).toBeGreaterThan(0);
        const gone = evidenceIds(cards);
        expect(gone.size).toBeGreaterThan(0);
        const without = t.sharesKey
          ? { ...t.data, transactions: [], recurringStreams: [] }
          : { ...t.data, transactions: t.data.transactions.filter((x) => !gone.has(x.id)) };
        const after = new Set(detect(without).map(idOf));
        expect(cards.map(idOf).filter((id) => after.has(id))).toEqual([]);
      });
    }
  }
});

// Cash and balance cards read the whole of a person's spending, so a person who spends more has a
// different cushion: their cards are the ones that may rightly appear with new spending.
describe("charges at unrelated shops add no card of the type", () => {
  for (const t of everyone.filter((x) => !NO_TRANSACTION_EVIDENCE.includes(x.type))) {
    it(`${t.type}: ${t.name}`, () => {
      const of = (data: DetectionInput) =>
        detect(data)
          .filter((c) => c.type === t.type)
          .map(idOf);
      const before = new Set(of(t.data));
      expect(of(withUnrelatedCharges(t.data)).filter((id) => !before.has(id))).toEqual([]);
    });
  }
});

describe("moving every date by whole months leaves the same cards", () => {
  for (const months of [-14, -3, 1, 5, 12]) {
    for (const t of everyone) {
      it(`${t.type}: ${t.name}, ${months} months`, () => {
        expect(idsOf(shiftMonths(t.data, months))).toEqual(idsOf(t.data));
      });
    }
  }
});

describe("the same person at 3pm and at 7pm Pacific has the same cards", () => {
  // 3pm Pacific on Nov 12 is 23:00 UTC; 7pm is 03:00 UTC on Nov 13: the other side of UTC midnight.
  const [threePm, sevenPm] = ["2026-11-12T23:00:00Z", "2026-11-13T03:00:00Z"].map(
    (s) => new Date(s),
  );
  for (const t of everyone) {
    it(`${t.type}: ${t.name}`, () => {
      vi.useFakeTimers({ now: threePm });
      const afternoon = detect(t.data);
      vi.setSystemTime(sevenPm);
      const evening = detect(t.data);
      expect(evening).toEqual(afternoon);
    });
  }
});

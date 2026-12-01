import { describe, expect, it } from "vitest";
import { AS_OF, input, tx } from "./__fixtures__/build";
import { checkCandidates } from "./check";
import { detect } from "./detect";
import { recurringCharges } from "./subscriptions";
import { addDays } from "./units";

// Held-deploy 82739de, fault 2: a charge the Subscriptions page lists as recurring lost its card
// (a plan every 15 days: 26 a year on the page and the card, 25 in the checker's own count). The card,
// the page and the checker count a year the same way, for every cadence the recurring rule accepts.

const PLAN = {
  description: "ADOBE SYSTEMS",
  merchantName: "Adobe",
  pfcPrimary: "GENERAL_SERVICES",
  pfcDetailed: "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
  accountId: "acct_card",
};

const every = (days: number, count: number, cents: number) =>
  Array.from({ length: count }, (_, i) =>
    tx({ ...PLAN, date: addDays(AS_OF, -(count - 1 - i) * days), amountCents: cents }),
  );

const CADENCES: readonly [name: string, days: number, count: number][] = [
  ["weekly", 7, 20],
  ["every two weeks", 14, 20],
  ["every 15 days", 15, 24],
  ["every 28 days", 28, 12],
  ["monthly, 30 days", 30, 10],
  ["monthly, 31 days", 31, 10],
  ["quarterly", 91, 4],
];

describe("a card and the page it names count a year the same way", () => {
  for (const [name, days, count] of CADENCES) {
    it(`${name}: the card is kept and its yearly cost is the page row's`, () => {
      const data = input({ transactions: every(days, count, 1_425) });
      const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
      expect(row, "the page lists it").toBeTruthy();
      const cards = detect(data).filter((c) => c.type === "subscription_review");
      expect(cards).toHaveLength(1);
      expect(cards[0]!.amountCents).toBe(row!.annualCostCents);
      expect(cards[0]!.annualSavingsCents).toBe(row!.annualCostCents);
      const { dropped } = checkCandidates(data, cards);
      expect(dropped.map((d) => d.reason)).toEqual([]);
    });
  }

  // A plan the rule calls "every two weeks" (gaps of 13 to 16 days) is counted by its own gap, except
  // exactly 14: $14.25 every 15 days is 24.3 charges, $346.75 a year, not 26.
  it("counts a year from the plan's own gap when it is not 14 days", () => {
    const yearOf = (days: number) => {
      const data = input({ transactions: every(days, 24, 1_425) });
      const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
      const [card] = detect(data).filter((c) => c.type === "subscription_review");
      expect(card!.amountCents).toBe(row!.annualCostCents);
      return row!.annualCostCents;
    };
    expect(yearOf(14)).toBe(1_425 * 26);
    expect(yearOf(15)).toBe(34_675);
    expect(yearOf(13)).toBe(Math.round((1_425 * 365) / 13));
    expect(yearOf(16)).toBe(Math.round((1_425 * 365) / 16));
  });

  it("a yearly plan seen once: the card is kept", () => {
    const data = input({ transactions: every(365, 1, 9_900) });
    const cards = detect(data).filter((c) => c.type === "subscription_review");
    expect(cards.length).toBeGreaterThan(0);
    expect(checkCandidates(data, cards).dropped).toEqual([]);
  });

  it("still drops a card that claims more than the page lists", () => {
    const data = input({ transactions: every(15, 24, 1_425) });
    const [card] = detect(data).filter((c) => c.type === "subscription_review");
    const inflated = { ...card!, annualSavingsCents: card!.annualSavingsCents! * 3 };
    expect(checkCandidates(data, [inflated]).dropped).toHaveLength(1);
    const wrongCost = {
      ...card!,
      evidence: { ...card!.evidence, annualCostCents: card!.annualSavingsCents! * 3 },
    };
    expect(checkCandidates(data, [wrongCost]).dropped).toHaveLength(1);
  });
});

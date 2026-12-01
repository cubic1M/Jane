import { describe, expect, it } from "vitest";
import { AS_OF, input, plaidStream, tx } from "./__fixtures__/build";
import { checkCandidates } from "./check";
import { detect } from "./detect";
import { recurringCharges } from "./subscriptions";
import type { DetectionInput } from "./types";
import { addDays } from "./units";

// Walker 12-01, flag 2 (#2471 did not reach a linked bank): a plan every 15 days read $370.50 on a
// bank-reported stream (26 a year) and $346.75 on an uploaded one; gaps of 13 and 14 in turn read 27 a
// year. The page row, the finding, the card and the checker count a year from one function
// (chargesPerYear in src/detection/streams.ts), for a stream Jane found and one the bank reported.

const PLAN = {
  description: "ADOBE SYSTEMS",
  merchantName: "Adobe",
  pfcPrimary: "GENERAL_SERVICES",
  pfcDetailed: "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
  accountId: "acct_card",
};

// Charge days ending on AS_OF, the gaps between them taken from the end, repeating.
function daysOf(gaps: readonly number[], count: number, last = AS_OF): string[] {
  const days = [last];
  for (let i = 0; i < count - 1; i += 1) {
    days.unshift(addDays(days[0]!, -gaps[i % gaps.length]!));
  }
  return days;
}

// The same plan seen two ways: found from the uploaded lines, or reported by the bank as a stream.
function person(
  source: "found" | "bank",
  frequency: string,
  days: readonly string[],
  amounts: readonly number[],
  asOf = AS_OF,
): DetectionInput {
  const transactions = days.map((date, i) =>
    tx({
      ...PLAN,
      date,
      amountCents: amounts[Math.min(i, amounts.length - 1)]!,
      plaidTransactionId: source === "bank" ? `plaid_${i}` : null,
      categorySource: source === "bank" ? "plaid" : "rule",
    }),
  );
  return input({
    asOf,
    transactions,
    recurringStreams:
      source === "bank"
        ? [
            plaidStream({
              plaidStreamId: "adobe_stream",
              accountId: PLAN.accountId,
              merchantName: "Adobe",
              frequency,
              lastAmountCents: amounts[amounts.length - 1]!,
              averageAmountCents: amounts[amounts.length - 1]!,
              lastDate: days.at(-1)!,
              pfcPrimary: PLAN.pfcPrimary,
              pfcDetailed: PLAN.pfcDetailed,
              transactionIds: transactions.map((t) => t.plaidTransactionId!),
            }),
          ]
        : [],
  });
}

const CASES: readonly {
  name: string;
  gaps: number[];
  count: number;
  frequency: string;
  yearCents: number;
}[] = [
  {
    name: "gaps of 13 and 14 in turn",
    gaps: [13, 14],
    count: 24,
    frequency: "BIWEEKLY",
    yearCents: 37_050,
  },
  { name: "every 14 days", gaps: [14], count: 24, frequency: "BIWEEKLY", yearCents: 37_050 },
  { name: "every 15 days", gaps: [15], count: 24, frequency: "BIWEEKLY", yearCents: 34_675 },
  { name: "every 16 days", gaps: [16], count: 24, frequency: "BIWEEKLY", yearCents: 32_508 },
  {
    name: "the 1st and the 15th",
    gaps: [14, 17, 14, 16, 14, 17, 14, 17, 14, 16, 14, 17],
    count: 24,
    frequency: "SEMI_MONTHLY",
    yearCents: 34_200,
  },
];

describe("a two-week plan counts a year the same from a bank's stream and from the lines", () => {
  for (const c of CASES) {
    for (const source of ["found", "bank"] as const) {
      it(`${c.name}, ${source}: page = finding = card = checker = ${c.yearCents}`, () => {
        const data = person(source, c.frequency, daysOf(c.gaps, c.count), [1_425]);
        const rows = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
        expect(rows).toHaveLength(1);
        expect(rows[0]!.annualCostCents).toBe(c.yearCents);
        const cards = detect(data).filter((x) => x.type === "subscription_review");
        expect(cards).toHaveLength(1);
        expect(cards[0]!.amountCents).toBe(c.yearCents);
        expect(cards[0]!.annualSavingsCents).toBe(c.yearCents);
        // The checker holds the card to the page's row and finds nothing wrong.
        expect(checkCandidates(data, cards).dropped.map((d) => d.reason)).toEqual([]);
      });
    }
  }
});

describe("the price-rise card on a 15-day plan counts its year at the plan's own pace", () => {
  for (const source of ["found", "bank"] as const) {
    it(`${source}: $14.25 to $16.25 every 15 days is $48.67 a year, not $52`, () => {
      const days = daysOf([15], 12);
      const data = person(source, "BIWEEKLY", days, [
        ...Array<number>(10).fill(1_425),
        1_625,
        1_625,
      ]);
      const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
      expect(row!.annualCostCents).toBe(Math.round((1_625 * 365) / 15));
      const rises = detect(data).filter((x) => x.type === "price_increase");
      expect(rises).toHaveLength(1);
      expect(rises[0]!.annualSavingsCents).toBe(Math.round((200 * 365) / 15));
      expect(rises[0]!.annualSavingsCents).toBe(4_867);
      expect(checkCandidates(data, rises).dropped.map((d) => d.reason)).toEqual([]);
    });
  }
});

// The calendar sweep: the same plan read on each day from Dec 28 to Jan 5 (a month end and the year end)
// has the same year, whatever the day the person reads it.
describe("a 15-day plan has one year on every day across the year end", () => {
  const sweep = Array.from({ length: 9 }, (_, i) => addDays("2026-12-28", i));
  for (const source of ["found", "bank"] as const) {
    it(`${source}: $346.75 from Dec 28 to Jan 5`, () => {
      for (const day of sweep) {
        const data = person(source, "BIWEEKLY", daysOf([15], 24, day), [1_425], day);
        const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
        expect(row?.annualCostCents, day).toBe(34_675);
        const cards = detect(data).filter((x) => x.type === "subscription_review");
        expect(cards[0]?.amountCents, day).toBe(34_675);
      }
    });
  }
});

// CodeRabbit on #2480: the run's own gaps pace the plan, price rise included, so both sources agree.
describe("a price rise does not change which gaps pace the plan", () => {
  it("counts the same year from the lines and from the bank's stream", () => {
    const gaps = [15, 15, 15, 15, 15, 15, 15, 15, 15, 14, 15];
    const amounts = [...Array<number>(10).fill(1_425), 1_625, 1_625];
    const days = daysOf(gaps.slice().reverse(), 12);
    const year = (source: "found" | "bank") => {
      const data = person(source, "BIWEEKLY", days, amounts);
      return recurringCharges(data).find((r) => r.merchantKey === "adobe")?.annualCostCents;
    };
    expect(year("found")).toBe(year("bank"));
    expect(year("found")).toBe(1_625 * 26);
  });
});

// Walker 12-01 on #2480: one late charge on a 14-day plan dropped it to 365 over the median gap.
describe("a 14-day plan with a late charge is still 26 a year", () => {
  for (const source of ["found", "bank"] as const) {
    it(`${source}: $50 every 14 days with one charge late is $1,300.00`, () => {
      // Gaps from the newest, one charge late: a week for the bank's own stream; Jane's own detection
      // only reads gaps of 13 to 16, so a day late there (15 then 13).
      const days = daysOf(
        source === "bank" ? [14, 14, 14, 14, 21, 7] : [14, 14, 14, 14, 15, 13],
        24,
      );
      const data = person(source, "BIWEEKLY", days, [5_000]);
      const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
      expect(row!.annualCostCents).toBe(130_000);
      const cards = detect(data).filter((x) => x.type === "subscription_review");
      expect(cards[0]!.amountCents).toBe(130_000);
      expect(checkCandidates(data, cards).dropped.map((d) => d.reason)).toEqual([]);
    });
  }
});

// Walker 12-01 on 192ff5a, flag 2: the median gap decides, not one late or skipped charge.
describe("a 14-day plan with a slip or a skipped charge is still 26 a year", () => {
  const CASES = [
    {
      name: "$50, the last charge two days late",
      cents: 5_000,
      gaps: [16, 14, 14, 14, 14, 14],
      year: 130_000,
    },
    {
      name: "$800, one two-day slip",
      cents: 80_000,
      gaps: [14, 14, 14, 16, 12, 14, 14],
      year: 2_080_000,
    },
    {
      name: "$50, one charge skipped",
      cents: 5_000,
      gaps: [14, 14, 14, 28, 14, 14],
      year: 130_000,
    },
  ];
  for (const c of CASES) {
    it(`bank: ${c.name} is $${c.year / 100}`, () => {
      const data = person("bank", "BIWEEKLY", daysOf(c.gaps, 24), [c.cents]);
      const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
      expect(row!.annualCostCents).toBe(c.year);
      const cards = detect(data).filter((x) => x.type === "subscription_review");
      expect(cards[0]!.amountCents).toBe(c.year);
    });
  }
  it("found: $50, the last charge two days late is $1,300.00", () => {
    const data = person("found", "BIWEEKLY", daysOf([16, 14, 14, 14, 14, 14], 24), [5_000]);
    const [row] = recurringCharges(data).filter((r) => r.merchantKey === "adobe");
    expect(row!.annualCostCents).toBe(130_000);
  });
});

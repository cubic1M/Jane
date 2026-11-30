import { describe, expect, it } from "vitest";
import { NO_INCOME, estimateTaxes, type EstimateInput } from "@/planning/tax-estimate";
import { buildLadder, correctionsFor, snapshotOf } from "./tax-ladder";
import { resultWords } from "./tax-ladder-words";
import type { TaxEstimateView } from "./tax-estimate";

// The ladder rearranges the estimator's own numbers: every row's items add up to the row, and the
// rows add up to the result, to the cent.

const $ = (dollars: number) => Math.round(dollars * 100);

const base = (o: Partial<EstimateInput> = {}): EstimateInput => ({
  year: 2026,
  filingStatus: "single",
  childrenUnder17: 0,
  otherDependants: 0,
  state: null,
  income: { ...NO_INCOME, wagesCents: $(85_632), socialSecurityWagesCents: $(85_632) },
  studentLoanInterestCents: 0,
  mortgageInterestCents: 0,
  charityCents: 0,
  medicalCents: 0,
  otherStateLocalTaxCents: 0,
  federalWithheldCents: $(13_573.68),
  federalEstimatedPaidCents: 0,
  stateWithheldCents: 0,
  stateEstimatedPaidCents: 0,
  ...o,
});

function viewOf(input: EstimateInput, withholdingKnown = true): TaxEstimateView {
  return {
    year: input.year,
    estimate: estimateTaxes(input),
    input,
    withholdingKnown,
    paychecks: { count: 20, perYear: 26, left: 6, last: null, withheldPerPaycheckCents: 0 },
    corrections: [],
    soFar: { payers: [] },
  } as unknown as TaxEstimateView;
}

const CASES: [string, Partial<EstimateInput>][] = [
  ["a wage earner", {}],
  [
    "a freelancer",
    {
      income: { ...NO_INCOME, selfEmploymentCents: $(60_000), interestCents: $(300) },
      federalWithheldCents: 0,
      federalEstimatedPaidCents: $(4_000),
    },
  ],
  [
    "a family with children and a student loan",
    {
      filingStatus: "married_joint",
      childrenUnder17: 2,
      studentLoanInterestCents: $(900),
      otherAdjustmentsCents: $(500),
    },
  ],
  [
    "an itemizer with gains and dividends",
    {
      mortgageInterestCents: $(20_000),
      charityCents: $(6_000),
      otherStateLocalTaxCents: $(9_000),
      income: {
        ...NO_INCOME,
        wagesCents: $(150_000),
        socialSecurityWagesCents: $(150_000),
        dividendsCents: $(2_000),
        qualifiedDividendsCents: $(1_500),
        longTermGainsCents: $(8_000),
        shortTermGainsCents: -$(9_000),
      },
    },
  ],
  [
    "someone whose deductions are larger than the income",
    { income: { ...NO_INCOME, wagesCents: $(5_000), socialSecurityWagesCents: $(5_000) } },
  ],
  [
    "a retiree with Social Security",
    {
      income: { ...NO_INCOME, retirementCents: $(30_000), socialSecurityBenefitsCents: $(30_000) },
    },
  ],
  [
    "a high earner with the extra Medicare and investment taxes",
    {
      income: {
        ...NO_INCOME,
        wagesCents: $(400_000),
        socialSecurityWagesCents: $(184_500),
        interestCents: $(50_000),
      },
    },
  ],
  ["an earner owing the alternative minimum tax", { amtPreferenceCents: $(500_000) }],
  ["a credit Jane worked out elsewhere", { otherCreditsCents: $(300) }],
];

describe("the calculation ladder", () => {
  it.each(CASES)("%s: items add up to their rows and rows to the result", (_name, o) => {
    const view = viewOf(base(o));
    const ladder = buildLadder(view);
    const row = (id: string) => ladder.rows.find((r) => r.id === id)!;
    for (const r of ladder.rows) {
      if (r.items.length > 0)
        expect(
          r.items.reduce((s, i) => s + i.cents, 0),
          `row ${r.id}`,
        ).toBe(r.cents);
    }
    const e = view.estimate;
    // What came in, less what comes off first, is adjusted income; less deductions, what is taxed.
    expect(row("income").cents - row("adjustments").cents).toBe(row("agi").cents);
    expect(row("agi").cents - row("deductions").cents).toBe(row("taxable").cents);
    // The tax, the other taxes, less credits, is the total; less what was paid, the result.
    expect(row("tax").cents + row("other_taxes").cents - row("credits").cents).toBe(
      row("total_tax").cents,
    );
    expect(row("total_tax").cents - row("paid").cents).toBe(-e.refundCents);
    expect(ladder.resultCents).toBe(e.refundCents);
    expect(row("result").cents).toBe(Math.abs(e.refundCents));
    // Every number is the estimator's own.
    expect(row("total_tax").cents).toBe(e.totalTaxCents);
    expect(row("taxable").cents).toBe(e.taxableCents);
    expect(row("agi").cents).toBe(e.agiCents);
    expect(row("income").cents).toBe(e.totalIncomeCents);
  });

  it("names the standard deduction with its IRS figure, year and source", () => {
    const ladder = buildLadder(viewOf(base()));
    const std = ladder.rows.find((r) => r.id === "deductions")!.items[0]!;
    expect(std.cents).toBe($(16_100));
    expect(std.source).toMatchObject({ year: 2026 });
    expect(std.source!.url).toMatch(/^https:\/\/www\.irs\.gov\//);
    expect(std.source!.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("stops at the tax when what was withheld cannot be seen", () => {
    const ladder = buildLadder(viewOf(base(), false));
    expect(ladder.rows.map((r) => r.id)).not.toContain("paid");
    expect(ladder.rows.at(-1)!.id).toBe("total_tax");
    expect(ladder.resultCents).toBeNull();
  });

  it("offers a way to say each editable item is different", () => {
    const view = viewOf(base({ income: { ...NO_INCOME, selfEmploymentCents: $(10_000) } }));
    const ladder = buildLadder(view);
    const fixes = ladder.rows.flatMap((r) => r.items).flatMap((i) => (i.fix ? [i.key] : []));
    expect(fixes).toEqual(expect.arrayContaining(["self_employment", "withheld"]));
  });

  it("puts a correction under the row it bears on", () => {
    const rows = [
      { id: "1", kind: "not_income", payerKey: "x", label: "X", cents: null, paidTo: null },
      { id: "2", kind: "paid", payerKey: null, label: "IRS", cents: 100, paidTo: "federal" },
      { id: "3", kind: "deduction", payerKey: null, label: "D", cents: 100, paidTo: null },
    ];
    expect(correctionsFor(rows, "income").map((r) => r.id)).toEqual(["1"]);
    expect(correctionsFor(rows, "paid").map((r) => r.id)).toEqual(["2"]);
    expect(correctionsFor(rows, "deductions").map((r) => r.id)).toEqual(["3"]);
    expect(correctionsFor(rows, "credits")).toEqual([]);
    const cost = [{ ...rows[2]!, id: "4", kind: "business_cost" }];
    expect(correctionsFor(cost, "income").map((r) => r.id)).toEqual(["4"]);
  });

  it("says the before and after in a few words", () => {
    const owed = { totalTaxCents: $(5_000), refundCents: -$(1_200), withholdingKnown: true };
    expect(resultWords(owed)).toBe("about $1,200 owed");
    expect(resultWords({ ...owed, refundCents: $(664) })).toBe("about $664 back");
    expect(resultWords({ ...owed, withholdingKnown: false })).toBe("about $5,000 of tax");
    expect(resultWords({ ...owed, withholdingKnown: false, totalTaxCents: -$(664) })).toBe(
      "about $664 back",
    );
    expect(snapshotOf(viewOf(base()))).toMatchObject({ withholdingKnown: true });
  });

  it("uses no advice words", () => {
    const text = JSON.stringify(buildLadder(viewOf(base({ childrenUnder17: 2 }))));
    expect(text).not.toMatch(/\b(claim|elect|should|file your)\b/i);
  });
});

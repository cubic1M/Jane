import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FilingStatus } from "@/config/tax";
import { federalParams } from "@/config/tax-params";
import {
  childCredits,
  estimateTaxes,
  incomeTax,
  selfEmploymentTax,
  type EstimateInput,
  type TaxEstimate,
} from "@/planning/tax-estimate";
import { inputOf } from "./serialize";

// Tax T2: properties that hold for any person, on today's estimator and 2026 law. 200 runs each.
// The properties that need the rule engine (an unknown fact never turns a no into a yes, a child
// claimed twice is refused, a range holds its point) come with T11 to T13 and T23.

const P = federalParams(2026);
const RUNS = { numRuns: 200 };
const STATUS = fc.constantFrom<FilingStatus>(
  "single",
  "married_joint",
  "married_separate",
  "head_of_household",
);
const money = (max: number) => fc.integer({ min: 0, max });
const signed = (max: number) => fc.integer({ min: -max, max });

const person = fc
  .record({
    status: STATUS,
    children: fc.integer({ min: 0, max: 4 }),
    others: fc.integer({ min: 0, max: 3 }),
    age: fc.option(fc.integer({ min: 16, max: 95 }), { nil: null }),
    wages: money(150_000_000),
    se: money(50_000_000),
    interest: money(20_000_000),
    dividends: money(20_000_000),
    qualifiedShare: fc.double({ min: 0, max: 1, noNaN: true }),
    shortTerm: signed(20_000_000),
    longTerm: signed(20_000_000),
    rental: signed(10_000_000),
    retirement: money(60_000_000),
    unemployment: money(10_000_000),
    benefits: money(5_000_000),
    studentLoan: money(500_000),
    mortgage: money(4_000_000),
    charity: money(4_000_000),
    medical: money(4_000_000),
    salt: money(8_000_000),
    withheld: money(50_000_000),
    amtPreference: money(30_000_000),
  })
  .map((x) =>
    inputOf(
      2026,
      x.status,
      {
        wagesCents: x.wages,
        selfEmploymentCents: x.se,
        interestCents: x.interest,
        dividendsCents: x.dividends,
        qualifiedDividendsCents: Math.floor(x.dividends * x.qualifiedShare),
        shortTermGainsCents: x.shortTerm,
        longTermGainsCents: x.longTerm,
        rentalCents: x.rental,
        retirementCents: x.retirement,
        unemploymentCents: x.unemployment,
        socialSecurityBenefitsCents: x.benefits,
      },
      {
        childrenUnder17: x.children,
        otherDependants: x.others,
        age: x.age,
        studentLoanInterestCents: x.studentLoan,
        mortgageInterestCents: x.mortgage,
        charityCents: x.charity,
        medicalCents: x.medical,
        otherStateLocalTaxCents: x.salt,
        federalWithheldCents: x.withheld,
        amtPreferenceCents: x.amtPreference,
      },
    ),
  );

const refundable = (e: TaxEstimate) =>
  e.credits.additionalChildTaxCreditCents + e.credits.earnedIncomeCreditCents;
// What the person owes before refundable credits and payments (never negative).
const beforeRefundable = (e: TaxEstimate) => e.totalTaxCents + refundable(e);

const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === "object") Object.values(v).forEach(deepFreeze);
  return Object.freeze(v);
};

describe("the estimate, for any person", () => {
  it("owes nothing negative before refundable credits, and refund is paid less total", () => {
    fc.assert(
      fc.property(person, (input) => {
        const e = estimateTaxes(input);
        expect(beforeRefundable(e)).toBeGreaterThanOrEqual(0);
        expect(e.refundCents).toBe(e.paidCents - e.totalTaxCents);
      }),
      RUNS,
    );
  });

  it("keeps every credit at or above zero and within its cap", () => {
    fc.assert(
      fc.property(person, (input) => {
        const c = estimateTaxes(input).credits;
        const n = Math.min(3, input.childrenUnder17) as 0 | 1 | 2 | 3;
        expect(c.childTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(c.childTaxCreditCents).toBeLessThanOrEqual(
          input.childrenUnder17 * P.ctc.value.perChild,
        );
        expect(c.otherDependantCreditCents).toBeGreaterThanOrEqual(0);
        expect(c.otherDependantCreditCents).toBeLessThanOrEqual(
          input.otherDependants * P.ctc.value.otherDependant,
        );
        expect(c.additionalChildTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(c.additionalChildTaxCreditCents).toBeLessThanOrEqual(
          input.childrenUnder17 * P.ctc.value.refundablePerChild,
        );
        expect(c.earnedIncomeCreditCents).toBeGreaterThanOrEqual(0);
        expect(c.earnedIncomeCreditCents).toBeLessThanOrEqual(P.eitc.value.maxCredit[n]);
      }),
      RUNS,
    );
  });

  it("gives the earned income credit only to people the law allows it to", () => {
    fc.assert(
      fc.property(person, (input) => {
        const e = estimateTaxes(input);
        if (e.credits.earnedIncomeCreditCents === 0) return;
        expect(input.filingStatus).not.toBe("married_separate");
        expect(input.income.wagesCents + input.income.selfEmploymentCents).toBeGreaterThan(0);
        if (input.childrenUnder17 === 0) {
          expect(input.age).toBeGreaterThanOrEqual(P.eitc.value.childlessMinAge);
          expect(input.age).toBeLessThanOrEqual(P.eitc.value.childlessMaxAge);
        }
      }),
      RUNS,
    );
  });

  it("counts between none and 85% of Social Security benefits", () => {
    fc.assert(
      fc.property(person, (input) => {
        const e = estimateTaxes(input);
        expect(e.socialSecurityTaxableCents).toBeGreaterThanOrEqual(0);
        expect(e.socialSecurityTaxableCents).toBeLessThanOrEqual(
          Math.round((input.income.socialSecurityBenefitsCents ?? 0) * 0.85),
        );
      }),
      RUNS,
    );
  });

  it("gives the same answer twice and leaves its input alone", () => {
    fc.assert(
      fc.property(person, (input) => {
        const frozen = deepFreeze(structuredClone(input));
        expect(estimateTaxes(frozen)).toEqual(estimateTaxes(structuredClone(input)));
      }),
      RUNS,
    );
  });

  it("owes no less before refundable credits as wages rise (nothing else changing)", () => {
    fc.assert(
      fc.property(person, money(100_000_000), (input, more) => {
        // Gifts are not held at zero any more: since Tax T6 the itemized total is compared with the
        // standard deduction plus the gift deduction, so more wages cannot flip a person from
        // itemizing to a larger standard-plus-gifts and lower the tax.
        const base: EstimateInput = {
          ...input,
          income: { ...input.income, selfEmploymentCents: 0 },
        };
        const raised: EstimateInput = {
          ...base,
          income: {
            ...base.income,
            wagesCents: base.income.wagesCents + more,
            socialSecurityWagesCents: base.income.socialSecurityWagesCents + more,
          },
        };
        const before = estimateTaxes(base);
        const after = estimateTaxes(raised);
        // One cent of give where the alternative minimum tax is in play, and only there: Form 6251
        // line 10 is line 9 (the tentative minimum tax) less line 11 (the regular tax), two lines each
        // rounded on its own, so a cent more of wages can round the regular tax up and the tentative
        // tax not, and the difference falls a cent (the IRS lets every line round to the dollar, where the
        // same step is a dollar). Nothing else may fall: see the fixed case below.
        const give = Math.max(before.amtCents, after.amtCents) > 0 ? 1 : 0;
        expect(beforeRefundable(after) + give).toBeGreaterThanOrEqual(beforeRefundable(before));
      }),
      RUNS,
    );
  });

  // The property's counterexample of Nov 28 (seed -890962189): head of household, four children,
  // wages 5 cents, so the regular tax is all taken by the child credit and what is owed is the
  // alternative minimum tax alone: 15 cents, then 14 with a cent more of wages.
  it("fixed case: the one-cent step down is the AMT line's rounding, nothing else", () => {
    const at = (wagesCents: number) =>
      estimateTaxes({
        ...inputOf(
          2026,
          "head_of_household",
          {
            wagesCents,
            socialSecurityWagesCents: wagesCents,
            interestCents: 6_531_714,
            dividendsCents: 15,
            rentalCents: -1,
            retirementCents: 6_871_226,
            unemploymentCents: 4,
            socialSecurityBenefitsCents: 10,
          },
          {
            childrenUnder17: 4,
            mortgageInterestCents: 3_477_141,
            charityCents: 3_114_679,
            otherStateLocalTaxCents: 6,
            amtPreferenceCents: 5_221_485,
          },
        ),
      });
    const [a, b] = [at(5), at(6)];
    expect([a.incomeTaxCents, a.credits.childTaxCreditCents, a.amtCents]).toEqual([
      803_295, 803_295, 15,
    ]);
    expect([b.incomeTaxCents, b.credits.childTaxCreditCents, b.amtCents]).toEqual([
      803_296, 803_296, 14,
    ]);
    // Regular tax rose a cent (rounded), the tentative minimum tax did not: the AMT fell a cent.
    expect(a.totalTaxCents - b.totalTaxCents).toBe(1);
  });
});

describe("the pieces, for any income", () => {
  const taxable = money(200_000_000);

  it("taxes ordinary income no less as it rises, never above the top rate", () => {
    fc.assert(
      fc.property(STATUS, taxable, taxable, (s, x, y) => {
        const [lo, hi] = x <= y ? [x, y] : [y, x];
        expect(incomeTax(hi, 0, s)).toBeGreaterThanOrEqual(incomeTax(lo, 0, s));
        expect(incomeTax(hi, 0, s)).toBeLessThanOrEqual(Math.round(hi * 0.37));
      }),
      RUNS,
    );
  });

  it("taxes ordinary income plus gains no less as the ordinary part rises", () => {
    fc.assert(
      fc.property(STATUS, taxable, taxable, money(50_000_000), (s, x, y, gains) => {
        const [lo, hi] = x <= y ? [x, y] : [y, x];
        // Gains sit on top, so taxable income is the ordinary part plus the gains.
        expect(incomeTax(hi + gains, gains, s)).toBeGreaterThanOrEqual(
          incomeTax(lo + gains, gains, s),
        );
      }),
      {
        ...RUNS,
        // The one-cent step that random runs found only now and then (Tax T5): with two cents of gains
        // the tax at $1,999,999.99 was a cent HIGHER than at $2,000,000.00, because the ordinary tax
        // and each end of the gains stack were rounded separately. Now always run.
        examples: [["single", 199_999_997, 199_999_998, 2]],
      },
    );
  });

  it("is not a cent lower as taxable income rises by a cent, with gains on top (Tax T5)", () => {
    // Every cent of ordinary income from $1,999,999.00 to $2,000,001.00, with 0 to 33 cents of gains.
    for (const s of ["single", "married_joint", "married_separate", "head_of_household"] as const) {
      for (const gains of [0, 1, 2, 3, 5, 7, 11, 33]) {
        let before = -1;
        for (let ordinary = 199_999_900; ordinary <= 200_000_100; ordinary += 1) {
          const tax = incomeTax(ordinary + gains, gains, s);
          expect(tax, `${s} gains ${gains} ordinary ${ordinary}`).toBeGreaterThanOrEqual(before);
          before = tax;
        }
      }
    }
  });

  it("never takes the gains rates above what taxing it all as ordinary would", () => {
    fc.assert(
      fc.property(STATUS, taxable, money(200_000_000), (s, x, gains) => {
        expect(incomeTax(x, gains, s)).toBeLessThanOrEqual(incomeTax(x, 0, s));
      }),
      RUNS,
    );
  });

  it("takes self-employment tax no less as earnings rise", () => {
    fc.assert(
      fc.property(taxable, taxable, money(30_000_000), (x, y, ssWages) => {
        const [lo, hi] = x <= y ? [x, y] : [y, x];
        expect(selfEmploymentTax(hi, ssWages)).toBeGreaterThanOrEqual(
          selfEmploymentTax(lo, ssWages),
        );
      }),
      RUNS,
    );
  });

  it("takes the earned income credit away as income rises, to nothing past where it ends", () => {
    fc.assert(
      fc.property(fc.constantFrom(0, 1, 2, 3), money(6_000_000), money(6_000_000), (n, x, y) => {
        const from = P.eitc.value.phaseOutFrom.single[n];
        const end = from + Math.round(P.eitc.value.maxCredit[n] / P.eitc.value.phaseOutRate[n]);
        const at = (earned: number) =>
          estimateTaxes(
            inputOf(2026, "single", { wagesCents: earned }, { childrenUnder17: n, age: 30 }),
          ).credits.earnedIncomeCreditCents;
        const [lo, hi] = [from + Math.min(x, y), from + Math.max(x, y)];
        expect(at(hi)).toBeLessThanOrEqual(at(lo));
        if (hi >= end + 100) expect(at(hi)).toBe(0);
      }),
      RUNS,
    );
  });

  it("takes the child credits away as income rises, to nothing once they are used up", () => {
    fc.assert(
      fc.property(
        STATUS,
        fc.integer({ min: 1, max: 4 }),
        money(20_000_000),
        money(20_000_000),
        (s, children, x, y) => {
          const ctc = P.ctc.value;
          const total = (agiCents: number) => {
            const c = childCredits({
              status: s,
              children,
              others: 0,
              agiCents,
              earnedCents: 100_000_000,
              taxBeforeCreditsCents: 1_000_000_000,
            });
            return c.childCents + c.otherCents + c.refundableCents;
          };
          const from = ctc.phaseOutFrom[s];
          const [lo, hi] = [from + Math.min(x, y), from + Math.max(x, y)];
          expect(total(hi)).toBeLessThanOrEqual(total(lo));
          // $50 off for each $1,000 over: the credit is gone after (credit / $50) thousands.
          const gone = (children * ctc.perChild * ctc.phaseOutStep) / ctc.phaseOutPerStep;
          if (hi >= from + gone + ctc.phaseOutStep) expect(total(hi)).toBe(0);
        },
      ),
      RUNS,
    );
  });
});

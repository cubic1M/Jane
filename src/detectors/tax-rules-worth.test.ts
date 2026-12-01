import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { firstPassFigures } from "@/lib/tax-estimate-rules";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import { householdOf, type FactSeed } from "@/planning/tax-engine/household-of";
import { EDUCATION_RULES } from "@/planning/tax-engine/rules/education";
import {
  creditWorths,
  estimateTaxes,
  NO_INCOME,
  type EstimateInput,
} from "@/planning/tax-estimate";
import { cardFor } from "./tax-rules";

// A credit card's worth is what the credit does in the person's own estimate, never the credit's size
// (found by the walker on main 82739de: a student with no tax was promised $2,500 by the card while the
// Taxes page counted $1,000). The card takes its amount from the estimate's own figure
// (EvaluateOptions.creditWorthCents).

const $ = (d: number) => Math.round(d * 100);

const STUDENT: FactSeed[] = [
  { key: "residency.status", value: "citizen_or_green_card" },
  { key: "filing.status", value: "single" },
  { key: "filing.claimed_as_dependent", value: "no" },
  { key: "person.half_time", value: true },
  { key: "person.degree_program", value: "undergrad" },
  { key: "person.postsecondary_years_before", value: 1 },
  { key: "person.aotc_years_claimed", value: 0 },
  { key: "person.ssn_valid_for_work", value: "yes" },
  { key: "edu.qualified_expenses_paid", value: 400_000 },
  { key: "edu.tax_free_scholarships", value: 0 },
  { key: "person.birth_date", value: "1998-06-01" },
];

const person = (wages: number, children = 0, joint = false): EstimateInput => ({
  year: 2026,
  filingStatus: joint ? "married_joint" : "single",
  childrenUnder17: children,
  otherDependants: 0,
  state: null,
  income: { ...NO_INCOME, wagesCents: $(wages), socialSecurityWagesCents: $(wages) },
  studentLoanInterestCents: 0,
  mortgageInterestCents: 0,
  charityCents: 0,
  medicalCents: 0,
  otherStateLocalTaxCents: 0,
  federalWithheldCents: 0,
  federalEstimatedPaidCents: 0,
  stateWithheldCents: 0,
  stateEstimatedPaidCents: 0,
});

// The same steps the loader takes (src/lib/tax-estimate-rules.ts, tax-estimate.ts): a first pass, the
// rules priced on it, the estimate again with the results; the worth map is what the estimate counted.
function run(wages: number, facts: FactSeed[] = STUDENT, children = 0, joint = false) {
  const input = person(wages, children, joint);
  const first = estimateTaxes(input);
  const figures = firstPassFigures(first, input);
  const results = evaluateHousehold(
    householdOf({ taxYear: 2026, facts }),
    figures,
    EDUCATION_RULES,
  );
  const estimate = estimateTaxes({ ...input, ruleResults: results });
  const worth = creditWorths({ ...input, ruleResults: results }, estimate);
  return {
    input,
    first,
    results,
    estimate,
    worth,
    priced: { ...figures, creditWorthCents: worth },
  };
}

const aotc = EDUCATION_RULES.find((x) => x.id === "aotc")!;
const cardOf = (r: ReturnType<typeof run>) =>
  cardFor(
    aotc,
    r.results.find((x) => x.ruleId === "aotc")!,
    "demo",
    r.priced.creditWorthCents?.aotc,
  );

describe("a credit card's worth is the estimate's own figure", () => {
  it("a student with $0 tax: the card says $1,000, as the estimate counts (not the credit's $2,500)", () => {
    // Wages $9,000 are under the $16,100 standard deduction: taxable $0, tax $0. Form 8863: credit
    // $2,500, 40% refundable (line 16) = $1,000; the $1,500 nonrefundable part has no tax to take off.
    const r = run(9_000);
    expect(r.first.incomeTaxCents).toBe(0);
    expect(r.estimate.ruleCredits?.refundableCents).toBe($(1_000));
    expect(r.estimate.ruleCredits?.nonrefundableCents).toBe(0);
    const card = cardOf(r)!;
    expect(card.worthCents).toBe($(1_000));
    expect(card.why).toContain("$1,000");
    expect(card.why).not.toContain("$2,500");
  });

  it("a student with little tax: the card says the refundable $1,000 plus the tax the rest takes off", () => {
    // Wages $17,000: taxable $900, tax $90; the nonrefundable $1,500 takes the $90 there is.
    const r = run(17_000);
    expect(r.first.incomeTaxCents).toBe($(90));
    expect(r.estimate.ruleCredits?.nonrefundableCents).toBe($(90));
    expect(cardOf(r)!.worthCents).toBe($(1_000) + $(90));
  });

  it("a student with enough tax: the card and the estimate both say $2,500", () => {
    const r = run(40_000);
    expect(r.estimate.ruleCredits?.nonrefundableCents).toBe($(1_500));
    expect(cardOf(r)!.worthCents).toBe($(2_500));
  });

  it("walker's case: $31,200 pay, $6,000 tuition, filing jointly owes no tax: the card says $1,000, as Taxes counts", () => {
    // Joint standard deduction $32,200 > $31,200: tax $0. Credit $2,500 (expenses over $4,000 cap),
    // refundable 40% = $1,000, the $1,500 nonrefundable part has no tax to take off.
    const facts: FactSeed[] = [...STUDENT, { key: "edu.qualified_expenses_paid", value: 600_000 }];
    const joint = run(31_200, facts, 0, true);
    expect(joint.first.incomeTaxCents).toBe(0);
    expect(joint.estimate.ruleCredits?.refundableCents).toBe($(1_000));
    expect(joint.estimate.ruleCredits?.nonrefundableCents).toBe(0);
    const card = cardOf(joint)!;
    expect(card.worthCents).toBe($(1_000));
    expect(card.why).not.toContain("$2,500");
    // The page's "could change by up to": nothing more is waiting, so nothing is added.
    expect(joint.estimate.ruleCredits?.mostCredits).toBeNull();
  });

  it("walker's case, single: tax $1,564 takes the $1,500; the card keeps $2,500 and Taxes counts $1,500 plus the $1,000 paid back", () => {
    const facts: FactSeed[] = [...STUDENT, { key: "edu.qualified_expenses_paid", value: 600_000 }];
    const single = run(31_200, facts);
    expect(single.first.incomeTaxCents).toBe($(1_564));
    expect(cardOf(single)!.worthCents).toBe($(2_500));
    expect(single.estimate.ruleCredits?.nonrefundableCents).toBe($(1_500));
  });

  it("with no estimate figure (the stand-ins) the card keeps the rule's own amount", () => {
    const r = run(9_000);
    const result = r.results.find((x) => x.ruleId === "aotc")!;
    expect(cardFor(aotc, result, "demo")!.worthCents).toBe($(2_500));
  });

  it("a card is never worth more than the credit changes in the person's own estimate", () => {
    for (const children of [0, 1, 2])
      for (const wages of [
        0, 5_000, 9_000, 16_100, 17_000, 20_000, 30_000, 40_000, 70_000, 85_000,
      ]) {
        for (const mode of ["real", "demo"] as const) {
          const r = run(wages, STUDENT, children);
          for (const rule of EDUCATION_RULES) {
            const result = r.results.find((x) => x.ruleId === rule.id)!;
            const card = cardFor(rule, result, mode, r.priced.creditWorthCents?.[rule.id]);
            if (!card) continue;
            // The estimate with this rule's verdict against the estimate without it, both at the end
            // that counts everything that might apply.
            const without = estimateTaxes({
              ...r.input,
              ruleResults: r.results.filter((x) => x.ruleId !== rule.id),
            });
            const refundWith =
              r.estimate.ruleCredits?.mostCredits?.refundCents ?? r.estimate.refundCents;
            const refundWithout =
              without.ruleCredits?.mostCredits?.refundCents ?? without.refundCents;
            expect(
              card.worthCents,
              `${rule.id} at $${wages}, ${children} children`,
            ).toBeLessThanOrEqual(refundWith - refundWithout);
          }
        }
      }
  });
});

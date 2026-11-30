import { describe, expect, it } from "vitest";
import { federalParams, SUPPORTED_TAX_YEARS } from "@/config/tax-params";
import { catalogueProblems } from "@/planning/tax-engine/catalogue";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import { householdOf, type FactSeed } from "@/planning/tax-engine/household-of";
import {
  aotcAmounts,
  aotcBeforePhaseOut,
  AOTC_RULE,
  EDUCATION_RULES,
  llcAmounts,
  llcBeforePhaseOut,
  phaseShare,
  refundableAllowed,
  repriceEducation,
} from "@/planning/tax-engine/rules/education";
import { repriceCredit } from "@/planning/tax-engine/credits";
import { figureOf } from "@/planning/tax-engine/trace";
import { estimateTaxes, NO_INCOME, type EstimateInput } from "@/planning/tax-estimate";

// The education rules (tax roadmap step T14). The bench cases (Publication 970's worked examples, the
// roadmap's HE-5a to HE-5d and the edges of each condition) are in src/tax-bench/rule-cases and run by the
// coverage test; the arithmetic and the conditions are also checked by hand below.

describe("the rules", () => {
  it("are a sound catalogue", () => {
    expect(catalogueProblems(EDUCATION_RULES)).toEqual([]);
  });

  it("cover every supported year", () => {
    for (const r of EDUCATION_RULES) expect(r.years).toEqual([...SUPPORTED_TAX_YEARS]);
  });
});

describe("phaseShare (Form 8863 lines 4 to 6)", () => {
  const single = [8_000_000, 9_000_000] as const;
  it("is 1 up to the start, 0 from the end, the share of the range between", () => {
    expect(phaseShare(7_999_900, single)).toBe(1);
    expect(phaseShare(8_000_000, single)).toBe(1);
    expect(phaseShare(8_500_000, single)).toBe(0.5);
    expect(phaseShare(8_999_000, single)).toBe(0.001);
    expect(phaseShare(9_000_000, single)).toBe(0);
    expect(phaseShare(9_000_100, single)).toBe(0);
  });

  it("rounds to three places as the form says", () => {
    // 1/3 of the range left: 0.333, not 0.3333...
    expect(phaseShare(8_666_667, single)).toBe(0.333);
  });
});

describe.each(SUPPORTED_TAX_YEARS)("the arithmetic, %i", (year) => {
  const p = federalParams(year);
  it("AOTC: 100% of the first $2,000, 25% of the next, nothing over $4,000", () => {
    expect(aotcBeforePhaseOut(p, 0)).toBe(0);
    expect(aotcBeforePhaseOut(p, 100_000)).toBe(100_000);
    expect(aotcBeforePhaseOut(p, 200_000)).toBe(200_000);
    expect(aotcBeforePhaseOut(p, 300_000)).toBe(225_000);
    expect(aotcBeforePhaseOut(p, 400_000)).toBe(250_000);
    expect(aotcBeforePhaseOut(p, 4_300_00)).toBe(250_000);
  });

  it("LLC: 20% of up to $10,000", () => {
    expect(llcBeforePhaseOut(p, 500_000)).toBe(100_000);
    expect(llcBeforePhaseOut(p, 1_000_000)).toBe(200_000);
    expect(llcBeforePhaseOut(p, 5_000_000)).toBe(200_000);
  });

  it("40% of the reduced AOTC is refundable, only when allowed", () => {
    const base = { expensesCents: 400_000, magiCents: 0, joint: false };
    expect(aotcAmounts(p, { ...base, refundable: true })).toMatchObject({
      creditCents: 250_000,
      refundableCents: 100_000,
      nonrefundableCents: 150_000,
    });
    expect(aotcAmounts(p, { ...base, refundable: false })).toMatchObject({
      refundableCents: 0,
      nonrefundableCents: 250_000,
    });
  });

  it("the ranges are joint $160,000 to $180,000 and single $80,000 to $90,000, for both credits", () => {
    const joint = { expensesCents: 1_000_000, magiCents: 17_000_000, joint: true };
    expect(llcAmounts(p, joint).creditCents).toBe(100_000);
    expect(aotcAmounts(p, { ...joint, refundable: true }).creditCents).toBe(125_000);
    const single = { expensesCents: 1_000_000, magiCents: 8_500_000, joint: false };
    expect(llcAmounts(p, single).creditCents).toBe(100_000);
  });
});

const RESIDENT: FactSeed = { key: "residency.status", value: "citizen_or_green_card" };
const figures = (magi = 3_000_000) => ({
  magiCents: figureOf("magi", magi, "test"),
  earnedCents: figureOf("earned", 0, "test"),
  taxBeforeCreditsCents: figureOf("tax", 0, "test"),
});
const BASE: FactSeed[] = [
  RESIDENT,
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
const run = (extra: FactSeed[] = [], year = 2026, magi?: number) => {
  const facts = new Map<string, FactSeed>(BASE.map((f) => [f.key, f]));
  // A seed with no value takes the fact away: the person has not said it.
  for (const f of extra) {
    if (f.value === undefined) facts.delete(f.key);
    else facts.set(f.key, f);
  }
  return evaluateHousehold(
    householdOf({ taxYear: year, facts: [...facts.values()] }),
    figures(magi),
    EDUCATION_RULES,
  );
};
const of = (results: ReturnType<typeof run>, id: string) => results.find((r) => r.ruleId === id)!;

describe("what the rules say for one person", () => {
  it("never reads a fact it does not declare, and is the same twice", () => {
    const a = run();
    expect(a.flatMap((r) => r.undeclared)).toEqual([]);
    expect(JSON.stringify(run())).toBe(JSON.stringify(a));
  });

  it("says nothing it cannot back: with no facts at all it cannot tell yet and prices nothing", () => {
    const r = evaluateHousehold(householdOf({ taxYear: 2026 }), figures(), EDUCATION_RULES);
    for (const x of r) {
      expect(x.outcome).toBe("unknown");
      expect(x.amount?.lowCents).toBe(0);
    }
  });

  it("makes the two credits one choice: American opportunity yes shuts the lifetime credit out", () => {
    const r = run();
    expect(of(r, "aotc").outcome).toBe("yes");
    expect(of(r, "llc").outcome).toBe("no");
    expect(of(r, "llc").failed?.conditionId).toBe("american_opportunity_not_open");
  });

  it("gives the lifetime credit when the American opportunity credit is closed for a reason", () => {
    for (const extra of [
      [{ key: "person.degree_program", value: "grad" } as FactSeed],
      [{ key: "person.half_time", value: false } as FactSeed],
      [{ key: "person.postsecondary_years_before", value: 4 } as FactSeed],
      [{ key: "person.aotc_years_claimed", value: 4 } as FactSeed],
    ]) {
      const r = run(extra);
      expect(of(r, "aotc").outcome).toBe("no");
      expect(of(r, "llc").outcome).toBe("yes");
      expect(of(r, "llc").amount?.highCents).toBe(80_000);
    }
  });

  it("a nonresident gets neither", () => {
    const r = run([
      { key: "residency.status", value: "student_visa" },
      { key: "residency.first_visa_year", value: 2024 },
    ]);
    expect(r.map((x) => x.outcome)).toEqual(["no", "no"]);
  });

  it("an answer of 'not sure' about being a dependent is a question, not a guess", () => {
    const r = run([{ key: "filing.claimed_as_dependent", value: "unsure" }]);
    expect(of(r, "aotc").outcome).toBe("unknown");
    expect(of(r, "aotc").amount?.lowCents).toBe(0);
    expect(of(r, "llc").outcome).toBe("unknown");
  });

  it("no income end and no extra figure: the phase-out reads the first pass's AGI", () => {
    expect(of(run([], 2026, 8_500_000), "aotc").amount?.highCents).toBe(125_000);
    expect(of(run([], 2026, 9_000_000), "aotc").outcome).toBe("no");
    expect(of(run([], 2026, 9_000_000), "llc").outcome).toBe("no");
  });

  it("a dependent's phase-out is the claimer's: income of the student does not reduce it", () => {
    const r = run([{ key: "filing.claimed_as_dependent", value: "yes" }], 2026, 9_500_000);
    expect(of(r, "aotc")).toMatchObject({ outcome: "yes", claimant: "claiming_person" });
    expect(of(r, "aotc").amount).toMatchObject({ lowCents: 0, highCents: 250_000 });
  });

  it("scholarships take expenses down; all of it is $0 and no credit", () => {
    // $4,000 less $1,000 = $3,000: $2,000 + 25% of $1,000.
    expect(
      of(run([{ key: "edu.tax_free_scholarships", value: 100_000 }]), "aotc").amount,
    ).toMatchObject({ highCents: 225_000 });
    const r = run([{ key: "edu.tax_free_scholarships", value: 400_000 }]);
    expect(of(r, "aotc").failed?.conditionId).toBe("expenses_paid");
    expect(of(r, "llc").outcome).toBe("no");
  });

  it("the American opportunity credit has the same name in the wording", () => {
    expect(AOTC_RULE.name).toBe("the American opportunity credit");
  });
});

describe("Form 8863 line 7 (the refundable part)", () => {
  const status = (seeds: FactSeed[], year = 2026) =>
    refundableAllowed(householdOf({ taxYear: year, facts: seeds }), federalParams(year));
  const born = (value: string): FactSeed => ({ key: "person.birth_date", value });
  const parent = (value: boolean): FactSeed => ({ key: "person.parent_alive", value });
  const support = (value: boolean): FactSeed => ({
    key: "person.earned_under_half_support",
    value,
  });
  const months = (value: number): FactSeed => ({ key: "person.full_time_student_months", value });
  const single: FactSeed = { key: "filing.status", value: "single" };

  it("is allowed at 24 or older and on a joint return", () => {
    expect(status([born("2002-01-01")])).toBe("yes");
    expect(status([born("2010-01-01"), { key: "filing.status", value: "married_joint" }])).toBe(
      "yes",
    );
  });

  it("is barred when every condition is known: under 18, or 18 or a full-time student with earned income under half of support, and a parent alive", () => {
    expect(status([single, born("2010-05-05"), parent(true)])).toBe("no");
    expect(status([single, born("2008-05-05"), parent(true), support(true)])).toBe("no");
    expect(status([single, born("2006-05-05"), parent(true), support(true), months(5)])).toBe("no");
  });

  it("is allowed when one condition is known to fail: no parent alive, earned income over half of support, or not a full-time student", () => {
    expect(status([single, born("2010-05-05"), parent(false)])).toBe("yes");
    expect(status([single, born("2008-05-05"), parent(true), support(false)])).toBe("yes");
    expect(status([single, born("2006-05-05"), parent(true), support(false), months(9)])).toBe(
      "yes",
    );
    expect(status([single, born("2006-05-05"), parent(true), support(true), months(4)])).toBe(
      "yes",
    );
    // No parent alive settles it whatever the age, even with no birth date.
    expect(status([single, parent(false)])).toBe("yes");
  });

  it("is a range, not a guess, when a fact it turns on is not known (the age 18 and 19 to 23 cases need the support)", () => {
    expect(status([single, born("2008-05-05"), parent(true)])).toBe("unknown");
    expect(status([single, born("2006-05-05"), months(9)])).toBe("unknown");
    expect(status([single, born("2006-05-05"), parent(true), support(true)])).toBe("unknown");
    expect(status([single, born("2010-05-05")])).toBe("unknown");
    expect(status([])).toBe("unknown");
    // Not knowing the filing status is not knowing that it is not a joint return.
    expect(status([born("2010-05-05"), parent(true)])).toBe("unknown");
  });

  it("waits when the birth year is one of two and they fall either side of 24", () => {
    expect(status([born("2002/2003")])).toBe("unknown");
    expect(status([born("1998/1999")])).toBe("yes");
  });
});

describe("the conditions the review of this step tightened", () => {
  it("half time with no program named is not enough for the American opportunity credit", () => {
    const r = run([{ key: "person.degree_program", value: undefined as never }]);
    expect(of(r, "aotc").outcome).toBe("unknown");
    expect(of(r, "aotc").missing.map((m) => m.key)).toContain("person.degree_program");
  });

  it("a missing count of earlier American opportunity years is asked, not worked out from the years of study", () => {
    const r = run([{ key: "person.aotc_years_claimed", value: undefined as never }]);
    expect(of(r, "aotc").outcome).toBe("unknown");
    expect(of(r, "aotc").missing.map((m) => m.key)).toEqual(["person.aotc_years_claimed"]);
    expect(of(r, "llc").outcome).toBe("unknown");
  });

  it("from 2026 an unanswered SSN is asked, a no stops both credits, not sure only flags", () => {
    const missingSsn = run([{ key: "person.ssn_valid_for_work", value: undefined as never }]);
    expect(of(missingSsn, "aotc").outcome).toBe("unknown");
    expect(of(missingSsn, "aotc").missing.map((m) => m.key)).toEqual(["person.ssn_valid_for_work"]);
    const no = run([
      { key: "person.half_time", value: false },
      { key: "person.ssn_valid_for_work", value: "no" },
    ]);
    expect(of(no, "llc").failed?.conditionId).toBe("ssn_valid_for_work");
    const unsure = run([{ key: "person.ssn_valid_for_work", value: "unknown" }]);
    expect(of(unsure, "aotc").outcome).toBe("yes");
    // Before 2026 it is not read.
    expect(
      of(run([{ key: "person.ssn_valid_for_work", value: undefined as never }], 2025), "aotc")
        .outcome,
    ).toBe("yes");
  });

  it("with no filing status the verdict waits, and says no past the end of even the joint range", () => {
    const noStatus: FactSeed = { key: "filing.status", value: undefined as never };
    expect(of(run([noStatus], 2026, 8_500_000), "aotc").outcome).toBe("unknown");
    expect(of(run([noStatus], 2026, 8_500_000), "aotc").amount?.highCents).toBe(250_000);
    expect(of(run([noStatus], 2026, 19_000_000), "aotc").failed?.conditionId).toBe(
      "income_under_limit",
    );
  });

  it("a student who may be claimed by someone else has the other claimant's credit as the top of the range", () => {
    const r = run([{ key: "filing.claimed_as_dependent", value: "unsure" }], 2026, 8_500_000);
    expect(of(r, "aotc").outcome).toBe("unknown");
    expect(of(r, "aotc").amount).toMatchObject({
      lowCents: 0,
      highCents: 250_000,
      claimant: "self",
    });
  });

  it("the felony drug conviction is assumed, and the rule says so", () => {
    expect(AOTC_RULE.assumes).toMatch(/felony/);
  });

  it("pricing again at another income rebuilds the figure with the amount", () => {
    const aotc = of(run(), "aotc");
    const again = repriceEducation(federalParams(2026), aotc.amount!, 8_500_000);
    expect(again.highCents).toBe(125_000);
    expect(again.figure.cents).toBe(125_000);
    expect(again.figure.formula).toContain("at AGI 8500000");
  });
});

describe("a what-if prices the credit again at its own income (T14)", () => {
  const results = () => run([], 2026, 3_000_000);
  const input = (wagesCents: number): EstimateInput => ({
    year: 2026,
    filingStatus: "single",
    childrenUnder17: 0,
    otherDependants: 0,
    state: null,
    income: { ...NO_INCOME, wagesCents, socialSecurityWagesCents: wagesCents },
    studentLoanInterestCents: 0,
    mortgageInterestCents: 0,
    charityCents: 0,
    medicalCents: 0,
    otherStateLocalTaxCents: 0,
    federalWithheldCents: 0,
    federalEstimatedPaidCents: 0,
    stateWithheldCents: 0,
    stateEstimatedPaidCents: 0,
    ruleResults: results(),
  });
  const aotc = (wagesCents: number) =>
    estimateTaxes(input(wagesCents)).ruleCredits?.applied.find((a) => a.ruleId === "aotc");

  it("at the income it was priced at, the estimate's credit is the rule's own amount", () => {
    expect(aotc(3_000_000)?.amountCents).toBe(250_000);
  });

  it("at an income inside the phase-out it is the phase-out's share, as Form 8863 figures it", () => {
    // AGI $85,000 is half way through $80,000 to $90,000: 0.500 x $2,500.
    expect(aotc(8_500_000)?.amountCents).toBe(125_000);
  });

  it("at an income past the end it is nothing", () => {
    const line = aotc(9_500_000);
    expect((line?.nonrefundableUsedCents ?? 0) + (line?.refundableCents ?? 0)).toBe(0);
  });

  it("a verdict that cannot tell yet keeps its low end at $0 when priced again", () => {
    const unknown = of(
      run([{ key: "person.aotc_years_claimed", value: undefined as never }]),
      "aotc",
    );
    expect(unknown.outcome).toBe("unknown");
    expect(repriceCredit(unknown, federalParams(2026), 3_000_000).amount?.lowCents).toBe(0);
    expect(repriceCredit(unknown, federalParams(2026), 3_000_000).amount?.highCents).toBe(250_000);
  });
});

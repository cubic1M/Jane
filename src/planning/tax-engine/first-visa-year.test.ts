import { describe, expect, it } from "vitest";
import { taxFactSpec } from "@/config/tax-facts";
import { buildCredits } from "@/lib/tax-credits-view";
import type { TaxEstimateView } from "@/lib/tax-estimate";
import { KEYS_OF_TOLD } from "@/lib/tax-facts/told";
import { creditAt, hasNoSign, worthAsking } from "@/planning/tax-engine/credits";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import { householdOf, type FactSeed } from "@/planning/tax-engine/household-of";
import { EDUCATION_RULES } from "@/planning/tax-engine/rules/education";
import { toldTaxFacts } from "@/planning/tax-engine/told-answers";
import { figureOf } from "@/planning/tax-engine/trace";

// Found by the walker on main 82739de: a person who said "an F or J student visa" saw "Can't tell yet:
// the American opportunity credit, about $2,500" for ever, because the year they first came on the
// visa was asked nowhere; and a family with no tuition saw both education credits as "can't tell yet"
// with an amount.

const figures = {
  magiCents: figureOf("magi", 3_000_000, "test"),
  earnedCents: figureOf("earned", 3_000_000, "test"),
  taxBeforeCreditsCents: figureOf("tax", 0, "test"),
};
const STUDENT: FactSeed[] = [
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
const VISA: FactSeed = { key: "residency.status", value: "student_visa" };
const run = (facts: FactSeed[], year = 2026) =>
  evaluateHousehold(householdOf({ taxYear: year, facts }), figures, EDUCATION_RULES);
const aotcOf = (facts: FactSeed[], year?: number) =>
  run(facts, year).find((r) => r.ruleId === "aotc")!;
const told = (answer: string): FactSeed[] =>
  toldTaxFacts("first_visa_year", answer).map((f) => ({ key: f.key, value: f.value }));

describe("the year of the first visa can be asked and told", () => {
  it("is an askable fact with a told answer that writes it", () => {
    expect(taxFactSpec("residency.first_visa_year").askable).toBe(true);
    expect(KEYS_OF_TOLD.first_visa_year).toEqual(["residency.first_visa_year"]);
    expect(toldTaxFacts("first_visa_year", "2023_or_2024")).toEqual([
      { key: "residency.first_visa_year", value: 2023 },
    ]);
    expect(toldTaxFacts("first_visa_year", "before_2022")).toEqual([
      { key: "residency.first_visa_year", value: 2000 },
    ]);
    expect(toldTaxFacts("first_visa_year", "soon")).toEqual([]);
  });

  it("before it is told, the credit waits for it with its amount, since it can be asked", () => {
    const r = aotcOf([VISA, ...STUDENT]);
    expect(r.outcome).toBe("unknown");
    expect(r.missing.map((m) => m.key)).toContain("residency.first_visa_year");
    expect(worthAsking(r)).toBe(true);
    expect(creditAt(r, "most")).toBe(250_000);
  });

  it("a first year inside the five calendar years settles it: doesn't fit, with its reason", () => {
    const r = aotcOf([VISA, ...STUDENT, ...told("2023_or_2024")]);
    expect(r.outcome).toBe("no");
    expect(r.failed?.conditionId).toBe("residency");
  });

  it("a first year long ago leaves it open with nothing left to ask: no amount, nothing added", () => {
    const r = aotcOf([VISA, ...STUDENT, ...told("before_2022")]);
    expect(r.outcome).toBe("unknown");
    expect(worthAsking(r)).toBe(false);
    expect(creditAt(r, "most")).toBe(0);
    const view = {
      year: 2026,
      input: { ruleResults: [r] },
      estimate: { ruleCredits: undefined, refundCents: 0 },
    } as unknown as TaxEstimateView;
    const card = buildCredits(view, EDUCATION_RULES).cards[0]!;
    expect(card.state).toBe("cant_tell");
    expect(card.range).toBeNull();
    expect(card.highCents).toBe(0);
  });

  it("another visa has nothing to ask: no amount either", () => {
    const r = aotcOf([{ key: "residency.status", value: "other_visa" }, ...STUDENT]);
    expect(worthAsking(r)).toBe(false);
    expect(creditAt(r, "most")).toBe(0);
  });
});

describe("a credit with no sign it could apply is folded, with no amount", () => {
  it("no tuition seen and no student fact told: doesn't fit so far, nothing in the range", () => {
    const results = run([
      { key: "residency.status", value: "citizen_or_green_card" },
      { key: "filing.status", value: "single" },
    ]);
    for (const r of results) {
      expect(hasNoSign(r)).toBe(true);
      expect(creditAt(r, "most")).toBe(0);
    }
    const view = {
      year: 2026,
      input: { ruleResults: results },
      estimate: { ruleCredits: undefined, refundCents: 0 },
    } as unknown as TaxEstimateView;
    const credits = buildCredits(view, EDUCATION_RULES);
    for (const c of credits.cards) {
      expect(c.state).toBe("doesnt_fit");
      expect(c.range).toBeNull();
      expect(c.highCents).toBe(0);
      expect(c.reason).toMatch(/no tuition/);
    }
    expect(credits.couldChangeCents).toBe(0);
  });

  it("a student who has not been seen paying tuition is still asked", () => {
    const r = aotcOf([
      { key: "residency.status", value: "citizen_or_green_card" },
      { key: "person.half_time", value: true },
    ]);
    expect(hasNoSign(r)).toBe(false);
  });
});

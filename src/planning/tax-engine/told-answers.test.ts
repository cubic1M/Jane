import { describe, expect, it } from "vitest";
import { factsFromTold } from "@/lib/tax-facts/legacy";
import { fact } from "@/planning/tax-engine/facts";
import { householdOf } from "@/planning/tax-engine/household-of";
import { toldTaxFacts, withToldAnswers } from "@/planning/tax-engine/told-answers";

// What a tapped answer says as tax facts (tax roadmap T14): one mapping for the record's writers and
// for the question ranking.

describe("toldTaxFacts", () => {
  it("maps each education answer to the fact it settles", () => {
    expect(toldTaxFacts("enrollment", "undergrad")).toEqual([
      { key: "person.half_time", value: true },
      { key: "person.degree_program", value: "undergrad" },
    ]);
    expect(toldTaxFacts("enrollment", "less_than_half")).toEqual([
      { key: "person.half_time", value: false },
    ]);
    expect(toldTaxFacts("college_year", "2")).toEqual([
      { key: "person.postsecondary_years_before", value: 2 },
    ]);
    expect(toldTaxFacts("college_year", "4")).toEqual([
      { key: "person.postsecondary_years_before", value: 4 },
    ]);
    expect(toldTaxFacts("aotc_years", "yes")).toEqual([
      { key: "person.aotc_years_claimed", value: 4 },
    ]);
    expect(toldTaxFacts("aotc_years", "no")).toEqual([
      { key: "person.aotc_years_claimed", value: 0 },
    ]);
    expect(toldTaxFacts("ssn_valid_for_work", "no")).toEqual([
      { key: "person.ssn_valid_for_work", value: "no" },
    ]);
  });

  it("'not sure' about the SSN is stored as unknown, and 'not sure' about earlier years is nothing", () => {
    expect(toldTaxFacts("ssn_valid_for_work", "unsure")).toEqual([
      { key: "person.ssn_valid_for_work", value: "unknown" },
    ]);
    expect(toldTaxFacts("aotc_years", "unsure")).toEqual([]);
  });

  it("a value outside the choices, and a name with no tax fact, say nothing", () => {
    expect(toldTaxFacts("college_year", "9")).toEqual([]);
    expect(toldTaxFacts("ssn_valid_for_work", "maybe")).toEqual([]);
    expect(toldTaxFacts("employer_match", "yes")).toEqual([]);
  });

  it("is what the record's writer stores (one mapping, two readers)", () => {
    for (const [name, value] of [
      ["enrollment", "grad"],
      ["college_year", "3"],
      ["aotc_years", "no"],
      ["ssn_valid_for_work", "yes"],
      ["claimed_as_dependent", "unsure"],
      ["tax_residency", "student_visa"],
    ] as const) {
      const stored = factsFromTold(name, { value, day: "2026-11-29" }, 2026).map((f) => [
        f.key,
        f.value,
      ]);
      expect(stored, name).toEqual(toldTaxFacts(name, value).map((f) => [f.key, f.value]));
    }
  });
});

describe("withToldAnswers", () => {
  it("puts the answers into a copy of the household, as answers, and leaves the original alone", () => {
    const h = householdOf({ taxYear: 2026, facts: [{ key: "person.half_time", value: false }] });
    const next = withToldAnswers(h, { enrollment: "undergrad", college_year: "2" });
    expect(fact<boolean>(next, "person.half_time")).toMatchObject({
      value: true,
      origin: "answer",
      status: "known",
      confidence: 100,
    });
    expect(fact<number>(next, "person.postsecondary_years_before").value).toBe(2);
    expect(fact<boolean>(h, "person.half_time").value).toBe(false);
    expect(next).not.toBe(h);
  });
});

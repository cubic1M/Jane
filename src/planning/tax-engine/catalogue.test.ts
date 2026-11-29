import { describe, expect, it } from "vitest";
import { TAX_RULES, catalogueProblems } from "@/planning/tax-engine/catalogue";
import { TOY_CHILD_RULE, TOY_STUDENT_RULE } from "@/planning/tax-engine/toy-rules";

// What makes a set of rules sound (tax roadmap 1.4): the catalogue's own rules are sound, and the
// checks T12 adds (a name for the wording; one card per topic and year) fail a bad rule.

describe("catalogueProblems", () => {
  it("finds the real catalogue sound", () => {
    expect(catalogueProblems(TAX_RULES)).toEqual([]);
  });

  it("finds the toy rules sound", () => {
    expect(catalogueProblems([TOY_STUDENT_RULE, TOY_CHILD_RULE])).toEqual([]);
  });

  it("refuses a rule with no name, since every text it shows would be blank", () => {
    expect(catalogueProblems([{ ...TOY_STUDENT_RULE, name: "  " }])).toEqual([
      "toy.student: no name for the wording",
    ]);
  });

  it("refuses two rules that share a topic in the same year: they would be one card", () => {
    const a = { ...TOY_STUDENT_RULE, topic: "education_credit" as const, years: [2025, 2026] };
    const b = { ...TOY_CHILD_RULE, topic: "education_credit" as const, years: [2026, 2027] };
    expect(catalogueProblems([a, b])).toEqual([
      "toy.child: topic education_credit is toy.student's too for 2026: one card each",
    ]);
  });

  it("lets two rules that exclude each other share a card (one student's choice of credit)", () => {
    const a = {
      ...TOY_STUDENT_RULE,
      topic: "education_credit" as const,
      excludes: ["toy.child"],
    };
    const b = { ...TOY_CHILD_RULE, topic: "education_credit" as const, excludes: ["toy.student"] };
    expect(catalogueProblems([a, b])).toEqual([]);
    // Only when each names the other.
    expect(catalogueProblems([a, { ...b, excludes: [] }]).length).toBeGreaterThan(0);
  });

  it("lets two rules share a topic in different years, and any number have no topic", () => {
    const a = { ...TOY_STUDENT_RULE, topic: "education_credit" as const, years: [2025] };
    const b = { ...TOY_CHILD_RULE, topic: "education_credit" as const, years: [2026, 2027] };
    expect(catalogueProblems([a, b])).toEqual([]);
    expect(catalogueProblems([TOY_STUDENT_RULE, { ...TOY_CHILD_RULE, id: "toy.other" }])).toEqual(
      [],
    );
  });
});

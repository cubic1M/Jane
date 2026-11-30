import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { QUESTIONS } from "@/config/questions";
import {
  STUDENT_SHAPES,
  STUDENT_TODAY,
  inputFromStatements,
} from "@/detectors/__fixtures__/student-walk";
import { householdOf, type FactSeed } from "@/planning/tax-engine/household-of";
import { figureOf } from "@/planning/tax-engine/trace";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { bestQuestion, decidedBy, missingFacts } from "./questions";

// The education credits' questions (tax roadmap T14): a card that cannot tell yet is waiting for one
// fact, the question that asks for it is worth the credit it would settle, and an answer the person
// gives changes what the rule engine's cards say (the ranking asks "what would this answer change?" of
// the stored household too, not only of the older detectors).

const YEAR = 2026;
const FIGURES = {
  magiCents: figureOf("magi", 3_000_000, "test"),
  earnedCents: figureOf("earned", 3_000_000, "test"),
  taxBeforeCreditsCents: figureOf("tax", 142_000, "test"),
};

const STUDENT: FactSeed[] = [
  { key: "residency.status", value: "citizen_or_green_card" },
  { key: "filing.status", value: "single" },
  { key: "filing.claimed_as_dependent", value: "no" },
  { key: "person.half_time", value: true },
  { key: "person.degree_program", value: "undergrad" },
  { key: "person.birth_date", value: "1998-06-01" },
  { key: "person.ssn_valid_for_work", value: "yes" },
  { key: "edu.qualified_expenses_paid", value: 600_000, origin: "document" },
  { key: "edu.tax_free_scholarships", value: 200_000 },
];
const spec = (fact: string) => QUESTIONS.find((q) => q.fact === fact)!;

describe("the education credits' questions", () => {
  let base: ProfileInput;
  beforeAll(async () => {
    base = await inputFromStatements(STUDENT_SHAPES["fellowship-two-months"](), STUDENT_TODAY);
  });
  const dataWith = (facts: FactSeed[]): ProfileInput => ({
    ...base,
    told: { ...base.told, tax_residency: "citizen" },
    taxHouseholds: { [YEAR]: householdOf({ taxYear: YEAR, today: STUDENT_TODAY, facts }) },
    taxFigures: { [YEAR]: FIGURES },
  });

  it("the college year is worth the credit it would settle: the card waits for it", () => {
    const data = dataWith(STUDENT);
    const worth = decidedBy("college_year", spec("college_year"), data);
    expect(worth.cents).toBeGreaterThan(0);
    expect(worth.count).toBeGreaterThan(0);
  });

  it("the earlier years and the SSN are worth the same once the one before them is known", () => {
    const known = [
      ...STUDENT.filter((f) => f.key !== "person.ssn_valid_for_work"),
      { key: "person.postsecondary_years_before", value: 1 } as FactSeed,
    ];
    // Two facts are missing. "Yes, four" would close the credit whatever the SSN says, so that
    // answer decides something now; "no" alone would leave the card waiting for the SSN.
    expect(decidedBy("aotc_years", spec("aotc_years"), dataWith(known)).cents).toBeGreaterThan(0);
    const oneMissing = [...known, { key: "person.aotc_years_claimed", value: 0 } as FactSeed];
    expect(
      decidedBy("ssn_valid_for_work", spec("ssn_valid_for_work"), dataWith(oneMissing)).cents,
    ).toBeGreaterThan(0);
  });

  it("a person with no tuition is asked none of them", () => {
    const data = dataWith(STUDENT.filter((f) => !f.key.startsWith("edu.")));
    const asked = missingFacts(buildProfile(data), data).map((c) => c.spec.fact);
    expect(asked).not.toContain("college_year");
    expect(asked).not.toContain("aotc_years");
    expect(asked).not.toContain("ssn_valid_for_work");
  });

  it("the student the card waits for is asked the college year", () => {
    const data = dataWith(STUDENT);
    const next = bestQuestion(buildProfile(data), data, new Set());
    expect(next).not.toBeNull();
    const asked = missingFacts(buildProfile(data), data).map((c) => c.spec.fact);
    expect(asked).toContain("college_year");
  });
});

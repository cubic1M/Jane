import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { DEMO_ADVICE_LABEL } from "@/config/advice";
import { forRealAccount } from "@/lib/suggestions";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import type { FactSeed } from "@/planning/tax-engine/household-of";
import { householdOf } from "@/planning/tax-engine/household-of";
import { evaluateOnce } from "@/planning/tax-engine/findings";
import type { TaxRule } from "@/planning/tax-engine/rule";
import { TOY_CHILD_RULE, TOY_STUDENT_RULE } from "@/planning/tax-engine/toy-rules";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { STUDENT_SHAPES, STUDENT_TODAY, inputFromStatements } from "./__fixtures__/student-walk";
import { DETECTORS, runDetectors } from "./index";
import { taxReach } from "./tax-reach";
import { TAX_RULE_DETECTORS, cardFor, getsCard, taxRuleDetectors, toldNeedsOf } from "./tax-rules";

// The bridge from verdicts to cards (tax roadmap T12): a card only for a yes with the facts to back
// it, or an unknown with something to ask; a no and a thin unknown show nothing; the id carries the
// year; a real account's card passes the real-account check and a demo account's is labelled. The
// catalogue has no rules yet, so nobody sees one; the toy rules stand in for the credits.

const STUDENT_RULE: TaxRule = { ...TOY_STUDENT_RULE, topic: "education_credit" };
const CHILD_RULE: TaxRule = { ...TOY_CHILD_RULE, topic: "earned_income_credit" };
const YEAR = 2026;

const KNOWN: FactSeed[] = [
  { key: "residency.status", value: "citizen_or_green_card" },
  { key: "person.half_time", value: true },
  { key: "filing.status", value: "single" },
];

describe("taxRuleDetectors", () => {
  let student: ProfileInput;
  beforeAll(async () => {
    student = await inputFromStatements(STUDENT_SHAPES["fellowship-two-months"](), STUDENT_TODAY);
  });

  const withFacts = (facts: FactSeed[], year = YEAR): ProfileInput => ({
    ...student,
    taxHouseholds: { [year]: householdOf({ taxYear: year, today: STUDENT_TODAY, facts }) },
  });
  const run = (data: ProfileInput, rules: readonly TaxRule[], advice?: boolean) =>
    runDetectors({ profile: buildProfile(data), data, advice }, taxRuleDetectors({ rules }));

  it("a yes is one card for the year, stored under taxes:<topic>:<year>", () => {
    const cards = run(withFacts(KNOWN), [STUDENT_RULE], false);
    expect(cards.map((c) => c.id)).toEqual(["taxes:education_credit:2026"]);
    const [card] = cards;
    expect(card.capability).toBe("taxes");
    expect(card.topic).toBe("education_credit");
    expect(card.worthKind).toBe("earns");
    expect(card.worthCents).toBeGreaterThan(0);
  });

  it("on a real account the card passes forRealAccount, names no figure in its headline, and shows a percentage", () => {
    const [card] = run(withFacts(KNOWN), [STUDENT_RULE], false);
    expect(forRealAccount(card)).toBe(true);
    expect(card.factOnly).toBe(true);
    expect(card.headline).not.toMatch(/\$/);
    expect(card.why).toMatch(/may fit|could be about/);
    expect(card.confidence.percent).toBeGreaterThan(0);
    expect(card.confidence.percent).toBeLessThanOrEqual(85);
    expect(card.confidence.reason.length).toBeGreaterThan(0);
  });

  it("with no word on the account's kind it is read as a real account (the safe way round)", () => {
    const [card] = run(withFacts(KNOWN), [STUDENT_RULE]);
    expect(card.factOnly).toBe(true);
    expect(card.why).not.toContain(DEMO_ADVICE_LABEL);
  });

  it("in demo advice the card is labelled", () => {
    const [card] = run(withFacts(KNOWN), [STUDENT_RULE], true);
    expect(card.why).toContain(DEMO_ADVICE_LABEL);
    expect(card.factOnly).toBe(false);
  });

  it("a no shows nothing, and a no for one year leaves the other year's card alone", () => {
    const data = {
      ...student,
      taxHouseholds: {
        2025: householdOf({
          taxYear: 2025,
          today: STUDENT_TODAY,
          facts: [
            ...KNOWN.filter((f) => f.key !== "filing.status"),
            { key: "filing.status", value: "married_separate" },
          ],
        }),
        2026: householdOf({ taxYear: 2026, today: STUDENT_TODAY, facts: KNOWN }),
      },
    };
    expect(run(data, [STUDENT_RULE], false).map((c) => c.id)).toEqual([
      "taxes:education_credit:2026",
    ]);
  });

  it("a nonresident student gets no card for a credit that is for residents only", () => {
    const facts: FactSeed[] = [
      { key: "residency.status", value: "student_visa" },
      { key: "residency.first_visa_year", value: 2024 },
      { key: "person.half_time", value: true },
      { key: "filing.status", value: "single" },
    ];
    expect(run(withFacts(facts), [STUDENT_RULE], false)).toEqual([]);
  });

  it("an unknown with something to ask is a 'can't tell yet' card with no figure and a lower percentage", () => {
    const facts = KNOWN.filter((f) => f.key !== "person.half_time");
    const [card] = run(withFacts(facts), [STUDENT_RULE], false);
    expect(card.id).toBe("taxes:education_credit:2026");
    expect(card.title).toMatch(/can't tell yet/);
    expect(card.why).toContain("You study at least half time");
    for (const text of [card.title, card.headline, card.short, card.why])
      expect(text).not.toMatch(/\$/);
    expect(forRealAccount(card)).toBe(true);
    expect(card.confidence.percent).toBeLessThanOrEqual(45);
  });

  it("an unknown whose missing fact nobody can be asked for shows nothing", () => {
    const withChild = householdOf({
      taxYear: YEAR,
      today: STUDENT_TODAY,
      facts: [],
      members: [{ key: "child:a", label: "A child", relationship: "child" }],
    });
    const data = { ...student, taxHouseholds: { [YEAR]: withChild } };
    expect(run(data, [CHILD_RULE], false)).toEqual([]);
    const [result] = evaluateOnce(withChild, [CHILD_RULE]);
    expect(result.outcome).toBe("unknown");
    expect(getsCard(result)).toBe(false);
  });

  it("no household for the year, or a year with no IRS figures, is no card and no failure", () => {
    expect(run(student, [STUDENT_RULE], false)).toEqual([]);
    const old = householdOf({ taxYear: 2024, today: STUDENT_TODAY, facts: KNOWN });
    const failed: unknown[] = [];
    const cards = runDetectors(
      { profile: buildProfile(student), data: { ...student, taxHouseholds: { 2024: old } } },
      taxRuleDetectors({ rules: [{ ...STUDENT_RULE, years: [2025, 2026] }] }),
      (_d, error) => failed.push(error),
    );
    expect(cards).toEqual([]);
    expect(failed).toEqual([]);
  });

  it("a rule with no topic gets no detector; one with a topic gets one for each of its years", () => {
    expect(taxRuleDetectors({ rules: [TOY_STUDENT_RULE] })).toEqual([]);
    expect(taxRuleDetectors({ rules: [STUDENT_RULE] })).toHaveLength(STUDENT_RULE.years.length);
  });

  it("each detector says which told answers would settle its rule, so the next question is one that helps", () => {
    expect(toldNeedsOf(STUDENT_RULE).sort()).toEqual([
      "enrollment",
      "filing_status",
      "first_visa_year",
      "tax_residency",
    ]);
    const [detector] = taxRuleDetectors({ rules: [STUDENT_RULE] });
    expect(detector.needs).toEqual(toldNeedsOf(STUDENT_RULE));
  });

  it("runs the rules once for a household however many rules have a card", () => {
    const h = householdOf({ taxYear: YEAR, today: STUDENT_TODAY, facts: KNOWN });
    const rules = [STUDENT_RULE, CHILD_RULE];
    expect(evaluateOnce(h, rules)).toBe(evaluateOnce(h, rules));
  });

  it("a 2026 card is the same on 2026-12-30 and 2027-01-02: it follows the household's year, not the day", () => {
    const base = withFacts(KNOWN);
    const on = (today: string) =>
      run({ ...base, today }, [STUDENT_RULE], false).map((c) => ({ ...c, id: c.id }));
    const before = on("2026-12-30");
    expect(before).toHaveLength(1);
    for (const day of ["2026-12-31", "2027-01-01", "2027-01-02"]) expect(on(day)).toEqual(before);
  });

  it("gives the same card twice for the same facts", () => {
    const data = withFacts(KNOWN);
    expect(run(data, [STUDENT_RULE], false)).toEqual(run(data, [STUDENT_RULE], false));
  });

  it("cardFor is null for a rule with no topic", () => {
    const h = householdOf({ taxYear: YEAR, today: STUDENT_TODAY, facts: KNOWN });
    const [result] = evaluateOnce(h, [TOY_STUDENT_RULE]);
    expect(cardFor(TOY_STUDENT_RULE, result, "real")).toBeNull();
  });
});

describe("the reach scoreboard", () => {
  it("counts a rule's detectors against the tool they cover", () => {
    const [reach] = taxReach(
      ["tax_plan"],
      [...DETECTORS, ...taxRuleDetectors({ rules: [STUDENT_RULE] })],
    );
    expect(reach.detectors).toContain("education_credit");
    expect(reach.unevaluated).toEqual([]);
  });
});

describe("the registry", () => {
  it("holds one detector per year of each catalogue rule that has a topic (none while the catalogue is empty)", () => {
    const expected = TAX_RULES.filter((r) => r.topic).reduce((n, r) => n + r.years.length, 0);
    expect(TAX_RULE_DETECTORS).toHaveLength(expected);
    for (const d of TAX_RULE_DETECTORS) expect(DETECTORS).toContain(d);
  });
});

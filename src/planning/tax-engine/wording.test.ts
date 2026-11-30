import { describe, expect, it } from "vitest";
import { DEMO_ADVICE_LABEL } from "@/config/advice";
import { TAX_FACT_KEYS, TAX_FINDING_CONFIDENCE_CAP } from "@/config/tax-facts";
import { HEADLINE_MAX, HEADLINE_MAX_WORDS, SHORT_MAX } from "@/detectors/contract";
import { checkGuardrails } from "@/lib/guardrails";
import { tellsThemToAct } from "@/lib/real-account-text";
import type { Missing, RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { TOY_CHILD_RULE, TOY_STUDENT_RULE } from "@/planning/tax-engine/toy-rules";
import { figureOf } from "@/planning/tax-engine/trace";
import { findingConfidence, findingText, missingLabels, rangeText } from "./wording";

// Every template a finding can show a person, on a real account and in demo advice (tax roadmap
// 1.12): none tells a real account what to do, none says "qualify" without "may", none says
// claim, file, elect, switch, should, will get, guaranteed, or sends them to an expert; each fits the
// card's headline and short limits. A new rule's name and a new fact's label go through the same
// checks, so a bad one fails here before it is shown.

const BANNED =
  /\b(?:claim|claims|claimed|file|files|filed|elect|elected|switch|should|guaranteed|expert|tax professional)\b|\bwill get\b|\byou (?:qualify|can claim|may claim)\b/i;

const NAMES = [
  "the toy student credit",
  "the American opportunity credit",
  "the lifetime learning credit",
  "the child and dependent care credit",
  "the earned income credit",
  "the premium tax credit for marketplace coverage",
];

const rule = (name: string): Pick<TaxRule, "name" | "citation"> => ({
  name,
  citation: {
    title: "IRS Form 8863 instructions",
    url: "https://www.irs.gov/forms-pubs/about-form-8863",
  },
});

const missing = (...keys: Missing["key"][]): Missing[] =>
  keys.map((key) => ({ key, member: "self" }));

const result = (
  outcome: "yes" | "unknown" | "no",
  more: Partial<Pick<RuleResult, "missing" | "minConfidence" | "read">> & {
    lowCents?: number;
    highCents?: number;
  } = {},
): Pick<RuleResult, "outcome" | "taxYear" | "missing" | "amount" | "minConfidence" | "read"> => ({
  outcome,
  taxYear: 2026,
  missing: more.missing ?? [],
  minConfidence: more.minConfidence ?? 100,
  read: more.read ?? [],
  amount:
    outcome === "no"
      ? null
      : {
          figure: figureOf("credit.test", more.highCents ?? 242_000, "test"),
          lowCents: more.lowCents ?? 0,
          highCents: more.highCents ?? 242_000,
          claimant: "self",
        },
});

describe("a condition the rule takes as met", () => {
  it("is said on the card, for a real account and in demo advice", () => {
    const r = {
      ...rule("the American opportunity credit"),
      assumes: "the student has no felony drug conviction",
    };
    for (const mode of ["real", "demo"] as const) {
      const t = findingText(r, result("yes", { highCents: 250_000 }), mode)!;
      expect(t.why).toContain("Jane assumes the student has no felony drug conviction.");
      expect(t.why).not.toMatch(BANNED);
    }
  });
});

// A credit that goes on someone else's return (a dependent student's, T14).
const forTheClaimer = (): ReturnType<typeof result> => {
  const r = result("yes", { highCents: 250_000 });
  return { ...r, amount: { ...r.amount!, claimant: "claiming_person" } };
};

describe("a credit that goes on someone else's return", () => {
  for (const mode of ["real", "demo"] as const) {
    it(`says whose return it goes on, hedged and not counted (${mode})`, () => {
      const t = findingText(rule("the American opportunity credit"), forTheClaimer(), mode)!;
      expect(t.title).toMatch(/may go on the return of whoever lists you as a dependent/);
      expect(t.why).toContain("about $2,500");
      expect(t.why).toContain("does not count it in your own estimate");
      for (const text of texts(t)) {
        expect(text).not.toMatch(BANNED);
        if (mode === "real") expect(tellsThemToAct(text), text).toBe(false);
      }
      expect(t.headline.length).toBeLessThanOrEqual(HEADLINE_MAX);
      expect(t.short.length).toBeLessThanOrEqual(SHORT_MAX);
      if (mode === "demo") expect(t.why).toContain(DEMO_ADVICE_LABEL);
    });
  }
});

const texts = (t: NonNullable<ReturnType<typeof findingText>>) => [
  t.title,
  t.headline,
  t.short,
  t.why,
];

describe("rangeText", () => {
  it("says one figure or a range, in whole dollars", () => {
    expect(rangeText(0, 242_000)).toBe("about $2,420");
    expect(rangeText(242_000, 242_000)).toBe("about $2,420");
    expect(rangeText(100_000, 242_000)).toBe("about $1,000 to $2,420");
  });
});

describe("a real account's texts (W-H and W-N)", () => {
  const cases = NAMES.flatMap((name) => [
    ["yes", name, result("yes", { lowCents: 100_000 })] as const,
    [
      "yes with a fact missing",
      name,
      result("yes", { missing: missing("edu.tax_free_scholarships") }),
    ] as const,
    [
      "unknown",
      name,
      result("unknown", { missing: missing("residency.status", "person.half_time") }),
    ] as const,
  ]);

  it.each(cases)("%s, %s: tells no one to act, says nothing banned", (_label, name, r) => {
    const t = findingText(rule(name), r, "real")!;
    for (const text of texts(t)) {
      expect(tellsThemToAct(text), text).toBe(false);
      expect(text, text).not.toMatch(BANNED);
      expect(text).not.toMatch(/\bshe\b|\bher\b/i);
    }
    // The templates never use "qualify" at all.
    for (const text of texts(t)) expect(text).not.toMatch(/\bqualif/i);
    expect(t.why).toContain("not a tax return");
  });

  it.each(cases)("%s, %s: headline and short fit the card", (_label, name, r) => {
    const t = findingText(rule(name), r, "real")!;
    expect(t.headline.length).toBeLessThanOrEqual(HEADLINE_MAX);
    expect(t.headline.split(/\s+/).length).toBeLessThanOrEqual(HEADLINE_MAX_WORDS);
    expect(t.short.length).toBeLessThanOrEqual(SHORT_MAX);
  });

  it("a yes says 'may fit', hedges the figure, and names its source; the headline has no figure", () => {
    const t = findingText(rule("the toy student credit"), result("yes"), "real")!;
    expect(t.title).toBe("The toy student credit may fit your 2026 return");
    expect(t.why).toContain("it could be about $2,420");
    expect(t.why).toContain("(IRS Form 8863 instructions)");
    expect(t.headline).not.toMatch(/\$/);
  });

  it("an unknown names what is missing and shows no figure at all", () => {
    const t = findingText(
      rule("the toy student credit"),
      result("unknown", { missing: missing("residency.status", "person.half_time") }),
      "real",
    )!;
    for (const text of texts(t)) expect(text).not.toMatch(/\$/);
    expect(t.why).toContain("Still needed: Your status for US tax; You study at least half time");
    expect(t.short).toContain("Jane can't tell yet");
    expect(t.title).not.toMatch(/\bmay fit\b/);
  });

  it("an unknown for a dependent's credit names the return it would go on, not the student's own", () => {
    const base = result("unknown", { missing: missing("person.half_time") });
    const t = findingText(
      rule("the toy student credit"),
      { ...base, amount: { ...base.amount!, claimant: "claiming_person" } },
      "real",
    )!;
    expect(t.title).toContain("the return of whoever lists you as a dependent");
    expect(t.why).toContain("the return of whoever lists you as a dependent");
    expect(t.title).not.toMatch(/your 2026 return/);
    for (const text of texts(t)) expect(text).not.toMatch(/\$/);
  });

  it("a no has no text", () => {
    expect(findingText(rule("the toy student credit"), result("no"), "real")).toBeNull();
    expect(findingText(rule("the toy student credit"), result("no"), "demo")).toBeNull();
  });

  it("every fact a verdict can wait for can be named without a banned word", () => {
    for (const key of TAX_FACT_KEYS) {
      const t = findingText(
        rule("the toy student credit"),
        result("unknown", { missing: missing(key) }),
        "real",
      )!;
      for (const text of texts(t)) {
        expect(tellsThemToAct(text), `${key}: ${text}`).toBe(false);
        expect(text, `${key}: ${text}`).not.toMatch(BANNED);
      }
    }
  });

  it("a name too long for a headline still fits one", () => {
    const t = findingText(
      rule(
        "the premium tax credit for marketplace health coverage bought through a state exchange",
      ),
      result("yes"),
      "real",
    )!;
    expect(t.headline.length).toBeLessThanOrEqual(HEADLINE_MAX);
    expect(t.headline.split(/\s+/).length).toBeLessThanOrEqual(HEADLINE_MAX_WORDS);
  });

  it("the toy rules' own names pass too", () => {
    for (const r of [TOY_STUDENT_RULE, TOY_CHILD_RULE]) {
      const t = findingText(r, result("yes"), "real")!;
      for (const text of texts(t)) expect(tellsThemToAct(text), text).toBe(false);
    }
  });
});

describe("demo advice texts (W-A)", () => {
  const cases = NAMES.flatMap((name) => [
    ["yes", name, result("yes", { lowCents: 100_000 })] as const,
    ["unknown", name, result("unknown", { missing: missing("residency.status") })] as const,
  ]);

  it.each(cases)(
    "%s, %s: labelled, fits the card, passes the demo-advice guardrail",
    (_l, name, r) => {
      const t = findingText(rule(name), r, "demo")!;
      expect(t.why).toContain(DEMO_ADVICE_LABEL);
      expect(t.headline.length).toBeLessThanOrEqual(HEADLINE_MAX);
      expect(t.headline.split(/\s+/).length).toBeLessThanOrEqual(HEADLINE_MAX_WORDS);
      expect(t.short.length).toBeLessThanOrEqual(SHORT_MAX);
      const allowed = [r.amount?.highCents ?? 0, r.amount?.lowCents ?? 0];
      for (const text of texts(t)) {
        expect(text, text).not.toMatch(
          /\bguaranteed\b|\bwill get\b|\bexpert\b|\btax professional\b/i,
        );
        expect(
          // Only the figures the fixture says the card may show: one it invents would be reported.
          checkGuardrails(text, allowed, undefined, "demo_advice"),
          text,
        ).toEqual({
          ok: true,
        });
      }
    },
  );
});

describe("missingLabels", () => {
  it("names a fact once, however many members it is missing for", () => {
    const labels = missingLabels([
      { key: "member.months_lived_with_you", member: "child:a" },
      { key: "member.months_lived_with_you", member: "child:b" },
    ]);
    expect(labels).toEqual(["Months they lived with you"]);
  });
});

describe("findingConfidence", () => {
  it("is the least sure fact, capped: a yes at most 85%, an unknown at most 45%", () => {
    expect(
      findingConfidence({ ...result("yes", { minConfidence: 100 }), missing: [] }).percent,
    ).toBe(TAX_FINDING_CONFIDENCE_CAP.yes);
    expect(
      findingConfidence({ ...result("yes", { minConfidence: 60 }), missing: [] }).percent,
    ).toBe(60);
    expect(
      findingConfidence({
        ...result("unknown", { minConfidence: 100, missing: missing("person.half_time") }),
      }).percent,
    ).toBe(TAX_FINDING_CONFIDENCE_CAP.unknown);
  });

  it("always says why, and never 0", () => {
    const c = findingConfidence(result("yes", { minConfidence: 0 }));
    expect(c.percent).toBeGreaterThanOrEqual(1);
    expect(c.reason.length).toBeGreaterThan(10);
  });
});

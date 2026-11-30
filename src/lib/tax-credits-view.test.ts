import { describe, expect, it, vi } from "vitest";
import { tellsThemToAct } from "@/lib/real-account-text";
import type { CreditLine } from "@/planning/tax-engine/catalogue";
import type { RuleKind, RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { TOY_RULES } from "@/planning/tax-engine/toy-rules";
import { figureOf } from "@/planning/tax-engine/trace";
import { NO_INCOME, estimateTaxes, type EstimateInput } from "@/planning/tax-estimate";
import type { TaxEstimateView } from "./tax-estimate";
import { buildCredits, cardsIn } from "./tax-credits-view";

// The four states come from the estimate's own rule results and what it counted. The real
// CREDIT_ORDER is given test entries here, as in tax-estimate-credits.test.ts.
const ORDER = vi.hoisted((): CreditLine[] => [
  { ruleId: "t.edu", line: "schedule3.3", label: "Education credit" },
  { ruleId: "t.care", line: "schedule3.2", label: "Care credit" },
]);
vi.mock("@/planning/tax-engine/catalogue", async (orig) => ({
  ...(await orig<typeof import("@/planning/tax-engine/catalogue")>()),
  CREDIT_ORDER: ORDER,
}));

const $ = (d: number) => Math.round(d * 100);

const rule = (id: string, name: string): TaxRule => ({
  ...TOY_RULES[0]!,
  id,
  name,
  citation: { title: `${name} source`, url: "https://www.irs.gov/x" },
});
const RULES = [
  rule("t.edu", "the education credit"),
  rule("t.care", "the care credit"),
  rule("t.other", "the other credit"),
  rule("t.no", "the closed credit"),
  rule("t.maybe", "the waiting credit"),
];

const result = (
  ruleId: string,
  kind: RuleKind,
  o: Partial<RuleResult> & { high?: number; low?: number } = {},
): RuleResult => {
  const high = o.high ?? $(1_000);
  const outcome = o.outcome ?? "yes";
  return {
    ruleId,
    ruleVersion: 1,
    taxYear: 2026,
    kind,
    claimant: "self",
    outcome,
    failed: null,
    missing: [],
    read: [],
    amount:
      outcome === "no"
        ? null
        : {
            figure: figureOf(`credit.${ruleId}`, high, "test"),
            lowCents: o.low ?? high,
            highCents: high,
            claimant: o.claimant ?? "self",
          },
    fingerprint: "x",
    paramsVersion: "x",
    minConfidence: 100,
    undeclared: [],
    ...o,
  } as RuleResult;
};

const input = (ruleResults: RuleResult[]): EstimateInput => ({
  year: 2026,
  filingStatus: "single",
  childrenUnder17: 0,
  otherDependants: 0,
  state: null,
  income: { ...NO_INCOME, wagesCents: $(60_000), socialSecurityWagesCents: $(60_000) },
  studentLoanInterestCents: 0,
  mortgageInterestCents: 0,
  charityCents: 0,
  medicalCents: 0,
  otherStateLocalTaxCents: 0,
  federalWithheldCents: $(8_000),
  federalEstimatedPaidCents: 0,
  stateWithheldCents: 0,
  stateEstimatedPaidCents: 0,
  ruleResults,
});

const viewOf = (results: RuleResult[]) => {
  const i = input(results);
  return { year: 2026, input: i, estimate: estimateTaxes(i) } as unknown as TaxEstimateView;
};

describe("the credits section's four states", () => {
  const results = [
    result("t.edu", "credit_nonrefundable", { high: $(2_000) }),
    result("t.care", "credit_nonrefundable", { outcome: "yes", claimant: "claiming_person" }),
    result("t.other", "credit_nonrefundable", { high: $(500) }),
    result("t.no", "credit_nonrefundable", {
      outcome: "no",
      failed: {
        conditionId: "c",
        text: "It needs half-time study.",
        source: "https://www.irs.gov",
      },
    }),
    result("t.maybe", "credit_nonrefundable", {
      outcome: "unknown",
      low: 0,
      high: $(1_500),
      missing: [
        { key: "filing.claimed_as_dependent", member: "self" },
        { key: "filing.status", member: "self" },
      ],
    }),
  ];
  const view = viewOf(results);
  const credits = buildCredits(view, RULES);
  const by = (id: string) => credits.cards.find((c) => c.ruleId === id)!;

  it("counts only what the estimate takes off the tax", () => {
    const edu = by("t.edu");
    expect(edu.state).toBe("counted");
    expect(edu.countedCents).toBe($(2_000));
    // The counted cards add up to what the estimate counted, to the cent.
    const counted = cardsIn(credits, "counted").reduce((s, c) => s + c.countedCents, 0);
    const e = view.estimate.ruleCredits!;
    expect(counted).toBe(e.nonrefundableCents + e.refundableCents);
  });

  it("a credit for someone else's return, or with no place in the estimate, may fit and is not counted", () => {
    expect(by("t.care").state).toBe("may_fit");
    expect(by("t.care").reason).toMatch(/not in yours/);
    expect(by("t.other").state).toBe("may_fit");
    expect(by("t.other").countedCents).toBe(0);
    // Not in the total: the tax with only the counted credit is what the estimate says.
    expect(view.estimate.ruleCredits!.unplaced).toContain("t.other");
  });

  it("can't tell yet names the first thing it needs and how many more", () => {
    const c = by("t.maybe");
    expect(c.state).toBe("cant_tell");
    expect(c.need).toBe("Whether someone else lists you as a dependent");
    expect(c.moreNeeded).toBe(1);
    expect(c.countedCents).toBe(0);
  });

  it("a verdict worth nothing shows no amount", () => {
    const zero = buildCredits(
      viewOf([result("t.maybe", "credit_nonrefundable", { outcome: "unknown", low: 0, high: 0 })]),
      RULES,
    );
    expect(zero.cards[0]!.range).toBeNull();
  });

  it("doesn't fit gives the reason in one line and no amount", () => {
    const c = by("t.no");
    expect(c.state).toBe("doesnt_fit");
    expect(c.reason).toBe("It needs half-time study.");
    expect(c.range).toBeNull();
    expect(c.highCents).toBe(0);
  });

  it("every card is in exactly one state and none uses words that tell a person to act", () => {
    expect(credits.cards).toHaveLength(5);
    for (const c of credits.cards)
      for (const text of [c.reason, c.need ?? ""]) expect(tellsThemToAct(text), text).toBe(false);
  });

  it("shows its empty state when no rule knows the year", () => {
    const empty = buildCredits(viewOf([]), RULES);
    expect(empty.empty).toBe(true);
    expect(empty.cards).toEqual([]);
  });

  it("the maybes never change the total", () => {
    const withoutMaybes = viewOf(results.filter((r) => ["t.edu", "t.no"].includes(r.ruleId)));
    expect(view.estimate.totalTaxCents).toBe(withoutMaybes.estimate.totalTaxCents);
  });
});

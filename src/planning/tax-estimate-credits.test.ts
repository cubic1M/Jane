import { describe, expect, it, vi } from "vitest";
import { estimateTaxes, NO_INCOME, type EstimateInput } from "@/planning/tax-estimate";
import { creditOrderProblems, type CreditLine } from "@/planning/tax-engine/catalogue";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import { householdOf } from "@/planning/tax-engine/household-of";
import type { RuleKind, RuleResult } from "@/planning/tax-engine/rule";
import { TOY_RULES } from "@/planning/tax-engine/toy-rules";
import { figureOf } from "@/planning/tax-engine/trace";

// The estimate takes rule results (Tax T13). The real CREDIT_ORDER is empty until T14, so these tests
// give it test entries.
const ORDER = vi.hoisted((): CreditLine[] => [
  { ruleId: "t.care", line: "schedule3.2", label: "Care credit" },
  { ruleId: "t.edu", line: "schedule3.3", label: "Education credit" },
  { ruleId: "toy.student", line: "schedule3.3", label: "Toy student credit" },
  { ruleId: "t.late", line: "1040.28", label: "Late credit" },
]);
vi.mock("@/planning/tax-engine/catalogue", async (orig) => ({
  ...(await orig<typeof import("@/planning/tax-engine/catalogue")>()),
  CREDIT_ORDER: ORDER,
}));

const $ = (d: number) => Math.round(d * 100);

const result = (
  ruleId: string,
  kind: RuleKind,
  o: Partial<{
    outcome: RuleResult["outcome"];
    low: number;
    high: number;
    refundable: number;
    nonrefundable: number;
    claimant: RuleResult["claimant"];
    missing: RuleResult["missing"];
  }> = {},
): RuleResult => {
  const high = o.high ?? $(1_000);
  return {
    ruleId,
    ruleVersion: 1,
    taxYear: 2026,
    kind,
    claimant: o.claimant ?? "self",
    outcome: o.outcome ?? "yes",
    failed: null,
    missing: o.missing ?? [],
    read: [],
    amount: {
      figure: figureOf(`credit.${ruleId}`, high, "test"),
      lowCents: o.low ?? high,
      highCents: high,
      refundableCents: o.refundable,
      nonrefundableCents: o.nonrefundable,
      claimant: o.claimant ?? "self",
    },
    fingerprint: "x",
    paramsVersion: "x",
    minConfidence: 100,
    undeclared: [],
  };
};

const person = (wages: number, extra: Partial<EstimateInput> = {}): EstimateInput => ({
  year: 2026,
  filingStatus: "single",
  childrenUnder17: 0,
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
  ...extra,
});

describe("rule credits in the estimate", () => {
  it("a $2,500 credit split $1,500 / $1,000 against a tax of $1,420 gives $2,420 of credits and $0 tax after credits", () => {
    // Single, wages $30,000, 2026: taxable $30,000 - $16,100 = $13,900; 10% of $12,400 + 12% of $1,500
    // = $1,240 + $180 = $1,420.
    const none = estimateTaxes(person(30_000));
    expect(none.incomeTaxCents).toBe($(1_420));
    const e = estimateTaxes(
      person(30_000, {
        ruleResults: [
          result("t.edu", "credit_split", {
            high: $(2_500),
            refundable: $(1_000),
            nonrefundable: $(1_500),
          }),
        ],
      }),
    );
    const c = e.ruleCredits!;
    expect(c.nonrefundableCents).toBe($(1_420));
    expect(c.refundableCents).toBe($(1_000));
    expect(c.nonrefundableCents + c.refundableCents).toBe($(2_420));
    expect(e.totalTaxCents).toBe(-$(1_000));
    expect(c.applied.map((a) => [a.ruleId, a.amountCents])).toEqual([["t.edu", $(2_500)]]);
    expect(c.mostCredits).toBeNull();
  });

  it("a nonrefundable credit never takes more than the tax, and the leftover is lost", () => {
    const e = estimateTaxes(
      person(30_000, {
        ruleResults: [result("t.edu", "credit_nonrefundable", { high: $(5_000) })],
      }),
    );
    expect(e.ruleCredits!.nonrefundableCents).toBe($(1_420));
    expect(e.totalTaxCents).toBe(0);
  });

  it("applies credits in CREDIT_ORDER whatever order the results come in", () => {
    const e = estimateTaxes(
      person(30_000, {
        ruleResults: [
          result("t.edu", "credit_nonrefundable", { high: $(1_000) }),
          result("t.care", "credit_nonrefundable", { high: $(1_000) }),
        ],
      }),
    );
    expect(e.ruleCredits!.applied.map((a) => [a.ruleId, a.nonrefundableUsedCents])).toEqual([
      ["t.care", $(1_000)],
      ["t.edu", $(420)],
    ]);
  });

  it("Schedule 3 credits use the tax before the child tax credit does (Credit Limit Worksheet A)", () => {
    // Single, one child, wages $30,000: tax $1,420, child credit $2,200 ($1,700 refundable cap, 15% of
    // ($30,000 - $2,500) = $4,125). With a $1,000 education credit first: it takes $1,000, the child
    // credit takes the $420 left and its refundable part is min($2,200 - $420, $1,700) = $1,700:
    // total = 1,420 - 1,000 - 420 - 1,700 less the earned income credit. Child credit first (the old
    // order) would give 1,420 - 1,420 - 780 less the same earned income credit: $920 apart.
    const base = person(30_000, { childrenUnder17: 1 });
    const before = estimateTaxes(base);
    expect(before.credits.childTaxCreditCents).toBe($(1_420));
    expect(before.credits.additionalChildTaxCreditCents).toBe($(780));
    const e = estimateTaxes({
      ...base,
      ruleResults: [result("t.edu", "credit_nonrefundable", { high: $(1_000) })],
    });
    expect(e.credits.childTaxCreditCents).toBe($(420));
    expect(e.credits.additionalChildTaxCreditCents).toBe($(1_700));
    expect(e.totalTaxCents - before.totalTaxCents).toBe(-$(920));
  });

  it("otherCreditsCents is summed with the rule credits, before the child credit", () => {
    const e = estimateTaxes(
      person(30_000, {
        otherCreditsCents: $(400),
        ruleResults: [result("t.edu", "credit_nonrefundable", { high: $(2_000) })],
      }),
    );
    expect(e.ruleCredits!.nonrefundableCents).toBe($(1_020));
    expect(e.totalTaxCents).toBe(0);
  });

  it("a credit for someone else's return is never counted", () => {
    const e = estimateTaxes(
      person(30_000, {
        ruleResults: [
          result("t.edu", "credit_split", { high: $(2_500), claimant: "claiming_person" }),
        ],
      }),
    );
    expect(e.ruleCredits!.applied).toEqual([]);
    expect(e.totalTaxCents).toBe($(1_420));
    expect(e.ruleCredits!.forOthers).toEqual([
      { ruleId: "t.edu", label: "Education credit", amountCents: $(2_500) },
    ]);
    expect(e.ruleCredits!.mostCredits).toBeNull();
  });

  it("a rule that cannot tell yet counts nothing, and the most-credits end shows the range", () => {
    const e = estimateTaxes(
      person(30_000, {
        ruleResults: [
          result("t.edu", "credit_nonrefundable", {
            outcome: "unknown",
            low: 0,
            high: $(1_000),
            // Something the person can be asked: a fact nobody asks adds nothing to the range.
            missing: [{ key: "filing.status", member: "self" }],
          }),
        ],
      }),
    );
    expect(e.totalTaxCents).toBe($(1_420));
    expect(e.ruleCredits!.mostCredits!.totalTaxCents).toBe($(420));
    expect(e.ruleCredits!.mostCredits!.refundCents).toBe(-$(420));
  });

  it("a rule that says no counts nothing at either end", () => {
    const e = estimateTaxes(
      person(30_000, { ruleResults: [result("t.edu", "credit_nonrefundable", { outcome: "no" })] }),
    );
    expect(e.totalTaxCents).toBe($(1_420));
    expect(e.ruleCredits!.mostCredits).toBeNull();
  });

  it("a refundable credit is not limited by the tax; a split credit's refundable part counts only when sure", () => {
    const refundable = estimateTaxes(
      person(0, { ruleResults: [result("t.late", "credit_refundable", { high: $(700) })] }),
    );
    expect(refundable.totalTaxCents).toBe(-$(700));
    const split = estimateTaxes(
      person(30_000, {
        ruleResults: [
          result("t.edu", "credit_split", {
            low: $(1_500),
            high: $(2_500),
            refundable: $(1_000),
            nonrefundable: $(1_500),
          }),
        ],
      }),
    );
    // The sure amount is the nonrefundable part: nothing paid back is counted yet.
    expect(split.ruleCredits!.refundableCents).toBe(0);
    expect(split.totalTaxCents).toBe(0);
    expect(split.ruleCredits!.mostCredits!.totalTaxCents).toBe(-$(1_000));
  });

  it("a credit rule with no place in CREDIT_ORDER is not counted and is listed", () => {
    const e = estimateTaxes(
      person(30_000, { ruleResults: [result("t.nowhere", "credit_nonrefundable")] }),
    );
    expect(e.totalTaxCents).toBe($(1_420));
    expect(e.ruleCredits!.unplaced).toEqual(["t.nowhere"]);
  });

  it("no rule results leaves the estimate exactly as it was (no new key)", () => {
    const plain = estimateTaxes(person(30_000));
    expect(estimateTaxes(person(30_000, { ruleResults: [] }))).toEqual(plain);
    expect(JSON.stringify(plain)).not.toContain("ruleCredits");
  });

  it("the estimate takes the rule's own amount: one source with the card", () => {
    const h = householdOf({
      taxYear: 2026,
      facts: [
        { key: "residency.status", value: "citizen_or_green_card" },
        { key: "person.half_time", value: true },
        { key: "filing.status", value: "single" },
      ],
    });
    const results = evaluateHousehold(
      h,
      {
        magiCents: figureOf("magi", $(30_000), "t"),
        earnedCents: figureOf("earned", $(30_000), "t"),
        taxBeforeCreditsCents: figureOf("tax", $(1_420), "t"),
      },
      TOY_RULES,
    );
    const student = results.find((r) => r.ruleId === "toy.student")!;
    expect(student.outcome).toBe("yes");
    const e = estimateTaxes(person(30_000, { ruleResults: results }));
    const applied = e.ruleCredits!.applied.find((a) => a.ruleId === "toy.student")!;
    expect(applied.amountCents).toBe(student.amount!.lowCents);
    expect(e.ruleCredits!.nonrefundableCents).toBe(student.amount!.lowCents);
  });
});

describe("CREDIT_ORDER soundness", () => {
  it("finds a credit with no place, a repeat, a wrong line and a bad order", () => {
    const rules = TOY_RULES;
    expect(creditOrderProblems(rules, [])).toEqual(
      expect.arrayContaining([
        "toy.student: a credit with no place in CREDIT_ORDER",
        "toy.child: a credit with no place in CREDIT_ORDER",
      ]),
    );
    expect(
      creditOrderProblems(rules, [
        { ruleId: "toy.child", line: "1040.28", label: "a" },
        { ruleId: "toy.student", line: "schedule3.3", label: "b" },
        { ruleId: "toy.student", line: "schedule3.3", label: "b" },
        { ruleId: "nope", line: "schedule3.3", label: "c" },
      ]),
    ).toEqual(
      expect.arrayContaining([
        "toy.student: out of form-line order",
        "toy.student: placed twice in CREDIT_ORDER",
        "nope: in CREDIT_ORDER but not a rule",
      ]),
    );
  });
});

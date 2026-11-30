import { afterEach, describe, expect, it, vi } from "vitest";
import { NoTaxParamsError } from "@/config/tax-params";
import { catalogueProblems, CREDIT_ORDER, creditOrderProblems, TAX_RULES } from "./catalogue";
import { evaluateHousehold, type EvaluateOptions } from "./evaluate";
import { householdOf, type FactSeed } from "./household-of";
import type { TaxRule } from "./rule";
import { TOY_CHILD_RULE, TOY_RULES, TOY_STUDENT_RULE } from "./toy-rules";
import { figureOf } from "./trace";
import type { Tri } from "./tri";

const OPTS: EvaluateOptions = {
  magiCents: figureOf("magi", 0, "none"),
  earnedCents: figureOf("earned", 0, "none"),
  taxBeforeCreditsCents: figureOf("tax", 0, "none"),
};

const run = (seeds: FactSeed[], taxYear = 2026, rules: readonly TaxRule[] = TOY_RULES) =>
  evaluateHousehold(householdOf({ taxYear, facts: seeds }), OPTS, rules);

const byId = (results: ReturnType<typeof run>, id: string) => {
  const r = results.find((x) => x.ruleId === id);
  if (!r) throw new Error(`no result for ${id}`);
  return r;
};

const RESIDENT: FactSeed = { key: "residency.status", value: "citizen_or_green_card" };
const STUDENT: FactSeed[] = [
  RESIDENT,
  { key: "person.half_time", value: true },
  { key: "filing.status", value: "single" },
];

afterEach(() => vi.useRealTimers());

describe("the real catalogue", () => {
  it("holds the education rules (T14) and is sound, with each credit placed in CREDIT_ORDER", () => {
    expect(TAX_RULES.map((r) => r.id)).toEqual(["aotc", "llc"]);
    expect(CREDIT_ORDER.map((e) => [e.ruleId, e.line])).toEqual([
      ["aotc", "schedule3.3"],
      ["llc", "schedule3.3"],
    ]);
    expect(catalogueProblems(TAX_RULES)).toEqual([]);
    expect(creditOrderProblems(TAX_RULES)).toEqual([]);
    expect(catalogueProblems(TOY_RULES)).toEqual([]);
  });

  it("finds a bad rule set", () => {
    const bad: TaxRule = {
      ...TOY_CHILD_RULE,
      years: [2024],
      excludes: ["nothing.like.this"],
      conditions: [],
    };
    expect(catalogueProblems([bad, bad])).toEqual(
      expect.arrayContaining([
        "toy.child: id used twice",
        "toy.child: no figures for 2024",
        "toy.child: no conditions",
        "toy.child: excludes nothing.like.this, which is not a rule",
      ]),
    );
  });
});

describe("evaluateHousehold: the year", () => {
  it("refuses a year with no figures, the way the estimator does, even with no rules", () => {
    for (const year of [2024, 2028])
      expect(() => run([], year, []), String(year)).toThrow(NoTaxParamsError);
    expect(run([], 2026, [])).toEqual([]);
  });

  it("runs only the rules that apply to the year", () => {
    expect(run([], 2026).map((r) => r.ruleId)).toEqual(["toy.child", "toy.student"]);
    expect(run([], 2027).map((r) => r.ruleId)).toEqual(["toy.child"]);
  });
});

describe("evaluateHousehold: ordering", () => {
  it("returns results by rule order, whatever order the rules are given in", () => {
    const forward = run([], 2026, [TOY_CHILD_RULE, TOY_STUDENT_RULE]).map((r) => r.ruleId);
    const backward = run([], 2026, [TOY_STUDENT_RULE, TOY_CHILD_RULE]).map((r) => r.ruleId);
    expect(forward).toEqual(["toy.child", "toy.student"]);
    expect(backward).toEqual(forward);
  });

  it("breaks a tie in order by id", () => {
    const a: TaxRule = { ...TOY_CHILD_RULE, id: "toy.b", order: 5 };
    const b: TaxRule = { ...TOY_CHILD_RULE, id: "toy.a", order: 5 };
    expect(run([], 2026, [a, b]).map((r) => r.ruleId)).toEqual(["toy.a", "toy.b"]);
  });
});

describe("evaluateHousehold: a missing fact is a question, never an error", () => {
  it("says what it needs, in the order the rule asks, and never throws", () => {
    const r = byId(run([]), "toy.student");
    expect(r.outcome).toBe("unknown");
    expect(r.failed).toBeNull();
    expect(r.missing).toEqual([
      { key: "residency.status", member: "self" },
      { key: "person.half_time", member: "self" },
      { key: "filing.status", member: "self" },
    ]);
    expect(r.read).toEqual([]);
    expect(r.undeclared).toEqual([]);
  });

  it("prices an unknown outcome from $0 up, and keeps the high end", () => {
    const r = byId(run([]), "toy.student");
    expect(r.amount?.lowCents).toBe(0);
    expect(r.amount?.highCents).toBe(161_000);
  });

  it("names each member's fact for an each_member need", () => {
    const h = householdOf({
      taxYear: 2026,
      members: [
        { key: "child:a", label: "Child 1", relationship: "child" },
        { key: "child:b", label: "Child 2", relationship: "child" },
      ],
      facts: [{ key: "member.months_lived_with_you", member: "child:a", value: 3 }],
    });
    const r = evaluateHousehold(h, OPTS, [TOY_CHILD_RULE])[0];
    expect(r.outcome).toBe("unknown");
    expect(r.missing).toEqual([{ key: "member.months_lived_with_you", member: "child:b" }]);
  });

  it("is unknown with nothing to ask when nothing could settle it", () => {
    const h = householdOf({ taxYear: 2026 });
    const r = evaluateHousehold(h, OPTS, [TOY_CHILD_RULE])[0];
    expect(r.outcome).toBe("unknown");
    expect(r.missing).toEqual([]);
  });
});

describe("evaluateHousehold: one no settles it", () => {
  it("stops at the first no, names it, and asks for nothing else", () => {
    const r = byId(run([RESIDENT, { key: "person.half_time", value: false }]), "toy.student");
    expect(r.outcome).toBe("no");
    expect(r.failed?.conditionId).toBe("half_time");
    expect(r.failed?.source).toMatch(/^https:\/\//);
    // filing.status was never asked for.
    expect(r.missing).toEqual([]);
    expect(r.amount).toBeNull();
  });

  it("a no after an unknown still settles it", () => {
    const r = byId(
      run([RESIDENT, { key: "filing.status", value: "married_separate" }]),
      "toy.student",
    );
    expect(r.outcome).toBe("no");
    expect(r.failed?.conditionId).toBe("not_married_separate");
    expect(r.missing).toEqual([]);
  });

  it("is yes when every condition is met, with the amount and the facts it read", () => {
    const r = byId(run(STUDENT), "toy.student");
    expect(r.outcome).toBe("yes");
    expect(r.failed).toBeNull();
    expect(r.missing).toEqual([]);
    expect(r.amount).toMatchObject({ lowCents: 80_500, highCents: 161_000, claimant: "self" });
    expect(r.amount?.figure.params[0]).toMatchObject({
      path: "standardDeduction.single",
      year: 2026,
      value: 1_610_000,
      status: "verified",
    });
    expect(r.read.map((f) => f.key).sort()).toEqual([
      "filing.status",
      "person.half_time",
      "residency.status",
    ]);
    expect(r.minConfidence).toBe(100);
  });

  it("reports the lowest confidence among the facts it read", () => {
    const r = byId(
      run([
        RESIDENT,
        { key: "person.half_time", value: true, origin: "transaction" },
        { key: "filing.status", value: "single", status: "inferred" },
      ]),
      "toy.student",
    );
    expect(r.outcome).toBe("yes");
    expect(r.minConfidence).toBe(60);
  });

  it("lists as read, and counts the confidence of, only the facts it actually asked for", () => {
    // half_time is no, so the filing status is never asked for, though it is known and weak.
    const r = byId(
      run([
        RESIDENT,
        { key: "person.half_time", value: false },
        { key: "filing.status", value: "single", status: "inferred" },
      ]),
      "toy.student",
    );
    expect(r.outcome).toBe("no");
    expect(r.read.map((f) => f.key)).toEqual(["person.half_time", "residency.status"]);
    expect(r.minConfidence).toBe(100);
  });

  it("uses the year's own figures", () => {
    expect(byId(run(STUDENT, 2025), "toy.student").amount?.highCents).toBe(157_500);
    expect(byId(run(STUDENT, 2026), "toy.student").amount?.highCents).toBe(161_000);
  });
});

describe("evaluateHousehold: the residency gate comes first", () => {
  const without = (extra: FactSeed[]) => run([...extra, ...STUDENT.slice(1)]);

  it("a student visa in the first five calendar years is no, with the Publication 519 reason", () => {
    const r = byId(
      without([
        { key: "residency.status", value: "student_visa" },
        { key: "residency.first_visa_year", value: 2022 },
      ]),
      "toy.student",
    );
    expect(r.outcome).toBe("no");
    expect(r.failed).toMatchObject({
      conditionId: "residency",
      source: "https://www.irs.gov/publications/p519",
    });
    expect(r.failed?.text).toContain("Publication 519");
    expect(r.amount).toBeNull();
    expect(r.missing).toEqual([]);
  });

  it("2022 counts 2022 to 2026 as five years: 2027 is not settled by the visa alone", () => {
    const visa: FactSeed[] = [
      { key: "residency.status", value: "student_visa" },
      { key: "residency.first_visa_year", value: 2022 },
    ];
    expect(byId(run([...visa, ...STUDENT.slice(1)], 2026), "toy.student").outcome).toBe("no");
    // The toy student rule does not run for 2027; the gate itself is the same for any rule.
    const rule: TaxRule = { ...TOY_STUDENT_RULE, years: [2026, 2027] };
    const r = byId(run([...visa, ...STUDENT.slice(1)], 2027, [rule]), "toy.student");
    expect(r.outcome).toBe("unknown");
    expect(r.missing).toEqual([]);
  });

  it("lists only the gate facts it read: a citizen's weak first visa year is not one", () => {
    const r = byId(
      run([...STUDENT, { key: "residency.first_visa_year", value: 2020, status: "inferred" }]),
      "toy.student",
    );
    expect(r.outcome).toBe("yes");
    expect(r.read.map((f) => f.key)).not.toContain("residency.first_visa_year");
    expect(r.minConfidence).toBe(100);
  });

  it("a first visa year after the tax year settles nothing", () => {
    const r = byId(
      without([
        { key: "residency.status", value: "student_visa" },
        { key: "residency.first_visa_year", value: 2027 },
      ]),
      "toy.student",
    );
    expect(r.outcome).toBe("unknown");
    expect(r.missing).toEqual([]);
  });

  it("a student visa with no first year is unknown and asks for the year", () => {
    const r = byId(without([{ key: "residency.status", value: "student_visa" }]), "toy.student");
    expect(r.outcome).toBe("unknown");
    expect(r.missing).toEqual([{ key: "residency.first_visa_year", member: "self" }]);
    expect(r.amount?.lowCents).toBe(0);
  });

  it("no answer, or 'not sure', is unknown and asks for the status", () => {
    for (const seeds of [[], [{ key: "residency.status", value: "unsure" } as FactSeed]]) {
      const r = byId(without(seeds), "toy.student");
      expect(r.outcome).toBe("unknown");
      expect(r.missing).toEqual([{ key: "residency.status", member: "self" }]);
      expect(r.amount?.lowCents).toBe(0);
      expect(r.amount?.highCents).toBeGreaterThan(0);
    }
  });

  it("another visa is unknown with nothing to ask", () => {
    const r = byId(without([{ key: "residency.status", value: "other_visa" }]), "toy.student");
    expect(r.outcome).toBe("unknown");
    expect(r.missing).toEqual([]);
  });

  it("an unknown gate does not hide a no from the conditions", () => {
    const r = byId(run([{ key: "person.half_time", value: false }]), "toy.student");
    expect(r.outcome).toBe("no");
    expect(r.failed?.conditionId).toBe("half_time");
  });

  it("a resident passes straight to the conditions; a rule open to everyone is never gated", () => {
    expect(byId(run(STUDENT), "toy.student").outcome).toBe("yes");
    const visa: FactSeed[] = [
      { key: "residency.status", value: "student_visa" },
      { key: "residency.first_visa_year", value: 2025 },
      { key: "member.months_lived_with_you", member: "child:a", value: 12 },
    ];
    const h = householdOf({
      taxYear: 2026,
      facts: visa,
      members: [{ key: "child:a", label: "Child 1", relationship: "child" }],
    });
    expect(evaluateHousehold(h, OPTS, [TOY_CHILD_RULE])[0].outcome).toBe("yes");
  });
});

describe("evaluateHousehold: the child toy rule, split amounts", () => {
  it("counts each child who lived there six months and splits the credit", () => {
    const h = householdOf({
      taxYear: 2026,
      members: [
        { key: "child:a", label: "Child 1", relationship: "child" },
        { key: "child:b", label: "Child 2", relationship: "child" },
      ],
      facts: [
        { key: "member.months_lived_with_you", member: "child:a", value: 12 },
        { key: "member.months_lived_with_you", member: "child:b", value: 2 },
      ],
    });
    const r = evaluateHousehold(h, OPTS, [TOY_CHILD_RULE])[0];
    expect(r.outcome).toBe("yes");
    // One child counts: $2,200, of which $1,700 may be refundable.
    expect(r.amount).toMatchObject({
      lowCents: 220_000,
      highCents: 220_000,
      refundableCents: 170_000,
      nonrefundableCents: 50_000,
    });
  });
});

describe("evaluateHousehold: a child whose months are not known yet", () => {
  it("is in the high end and not the low end, and the result asks about it", () => {
    const h = householdOf({
      taxYear: 2026,
      members: [
        { key: "child:a", label: "Child 1", relationship: "child" },
        { key: "child:b", label: "Child 2", relationship: "child" },
      ],
      facts: [{ key: "member.months_lived_with_you", member: "child:a", value: 12 }],
    });
    const r = evaluateHousehold(h, OPTS, [TOY_CHILD_RULE])[0];
    expect(r.outcome).toBe("yes");
    expect(r.amount).toMatchObject({ lowCents: 220_000, highCents: 440_000 });
    expect(r.missing).toEqual([{ key: "member.months_lived_with_you", member: "child:b" }]);
  });
});

describe("evaluateHousehold: purity", () => {
  const people: FactSeed[][] = [[], STUDENT, [RESIDENT, { key: "person.half_time", value: false }]];

  it("gives the same verdicts for the same record, byte for byte, and ignores the clock", () => {
    for (const seeds of people) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-01T00:00:00Z"));
      const first = JSON.stringify(run(seeds));
      vi.setSystemTime(new Date("2031-09-09T12:34:56Z"));
      const second = JSON.stringify(run(seeds));
      vi.useRealTimers();
      expect(second).toBe(first);
    }
  });

  it("gives the same verdicts for a year whichever day the person looks at it (year end, UTC midnight)", () => {
    const days = ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"];
    // The facts' own dates are part of what a verdict read, so they are pinned.
    const pinned = days.map((d) =>
      JSON.stringify(
        evaluateHousehold(
          householdOf({
            taxYear: 2026,
            today: d,
            facts: STUDENT.map((f) => ({ ...f, asOf: "2026-06-01" })),
          }),
          OPTS,
          TOY_RULES,
        ),
      ),
    );
    expect(new Set(pinned).size).toBe(1);
  });

  it("does not change the household it is given", () => {
    const h = householdOf({ taxYear: 2026, facts: STUDENT });
    const before = JSON.stringify([...h.facts]);
    evaluateHousehold(h, OPTS, TOY_RULES);
    expect(JSON.stringify([...h.facts])).toBe(before);
  });

  it("reports a fact read that the rule did not declare, whether it is there or not, and however it is read", () => {
    const sloppy = (test: (facts: ReadonlyMap<string, unknown>) => Tri): TaxRule => ({
      ...TOY_CHILD_RULE,
      id: "toy.sloppy",
      conditions: [
        {
          ...TOY_STUDENT_RULE.conditions[0],
          // Declares person.half_time only.
          test: (h) => test(h.facts),
        },
      ],
      amountNeeds: [],
      amount: TOY_STUDENT_RULE.amount,
    });
    const reads: [string, (facts: ReadonlyMap<string, unknown>) => Tri][] = [
      ["get", (f) => (f.get("self/filing.status") ? "yes" : "unknown")],
      ["has", (f) => (f.has("self/filing.status") ? "yes" : "unknown")],
      ["walk", (f) => ([...f.keys()].length >= 0 && [...f].length >= 0 ? "yes" : "unknown")],
    ];
    for (const known of [true, false])
      for (const [how, test] of reads) {
        const facts: FactSeed[] = known ? [{ key: "filing.status", value: "single" }] : [];
        const r = evaluateHousehold(householdOf({ taxYear: 2026, facts }), OPTS, [sloppy(test)])[0];
        if (how === "walk" && !known) expect(r.undeclared, how).toEqual([]);
        else expect(r.undeclared, `${how}, known ${known}`).toEqual(["self/filing.status"]);
      }
    for (const good of run(STUDENT)) expect(good.undeclared).toEqual([]);
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxFactKey } from "@/config/tax-facts";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import { householdOf, type FactSeed } from "@/planning/tax-engine/household-of";
import { TOY_RULES } from "@/planning/tax-engine/toy-rules";
import { figureOf } from "@/planning/tax-engine/trace";

// Tax T11: properties of the rule engine, on the toy rules. The properties of the estimate are in
// properties.test.ts.

const RUNS = { numRuns: 300 };
const OPTS = {
  magiCents: figureOf("magi", 0, "none"),
  earnedCents: figureOf("earned", 0, "none"),
  taxBeforeCreditsCents: figureOf("tax", 0, "none"),
};
const MEMBERS = [
  { key: "child:a", label: "Child 1", relationship: "child" },
  { key: "child:b", label: "Child 2", relationship: "child" },
];

// Every fact the toy rules read, and the values it can take.
const SLOTS: { key: TaxFactKey; member: string; values: readonly unknown[] }[] = [
  {
    key: "residency.status",
    member: "self",
    values: ["citizen_or_green_card", "student_visa", "other_visa", "unsure"],
  },
  { key: "residency.first_visa_year", member: "self", values: [2018, 2021, 2022, 2025, 2026] },
  { key: "person.half_time", member: "self", values: [true, false] },
  {
    key: "filing.status",
    member: "self",
    values: ["single", "married_joint", "married_separate", "head_of_household"],
  },
  { key: "member.months_lived_with_you", member: "child:a", values: [0, 5, 6, 12] },
  { key: "member.months_lived_with_you", member: "child:b", values: [0, 5, 6, 12] },
];

// A household where each slot is either left unknown or given one of its values.
const KNOWN = fc.tuple(
  ...SLOTS.map((s) => fc.option(fc.constantFrom(...s.values), { nil: undefined })),
);

const seeds = (known: readonly unknown[]): FactSeed[] =>
  SLOTS.flatMap((s, i) =>
    known[i] === undefined ? [] : [{ key: s.key, member: s.member, value: known[i] }],
  );

const outcomes = (known: readonly unknown[], year: number) =>
  evaluateHousehold(
    householdOf({ taxYear: year, facts: seeds(known), members: MEMBERS }),
    OPTS,
    TOY_RULES,
  );

describe("Kleene monotonicity: learning a fact never turns a no into a yes", () => {
  it("a settled outcome (yes or no) is unchanged when an unknown fact is set", () => {
    fc.assert(
      fc.property(
        KNOWN,
        fc.nat(SLOTS.length - 1),
        fc.nat(10),
        fc.constantFrom(2025, 2026),
        (known, pick, valueAt, year) => {
          const unknownIdx = known.map((v, i) => (v === undefined ? i : -1)).filter((i) => i >= 0);
          if (unknownIdx.length === 0) return;
          const i = unknownIdx[pick % unknownIdx.length];
          const values = SLOTS[i].values;
          const after = known.map((v, j) => (j === i ? values[valueAt % values.length] : v));
          const before = outcomes(known, year);
          const next = outcomes(after, year);
          before.forEach((b, n) => {
            if (b.outcome !== "unknown") expect(next[n].outcome, b.ruleId).toBe(b.outcome);
            // A fact learned never removes a fact already needed from the others' view.
            expect(next[n].undeclared).toEqual([]);
          });
        },
      ),
      RUNS,
    );
  });

  it("an outcome of no is the same however the other unknowns are filled in", () => {
    fc.assert(
      fc.property(KNOWN, KNOWN, (a, b) => {
        // Merge b into a where a is unknown: a refinement of a.
        const refined = a.map((v, i) => (v === undefined ? b[i] : v));
        const before = outcomes(a, 2026);
        const after = outcomes(refined, 2026);
        before.forEach((r, n) => {
          if (r.outcome === "no") expect(after[n].outcome).toBe("no");
          if (r.outcome === "yes") expect(after[n].outcome).toBe("yes");
        });
      }),
      RUNS,
    );
  });
});

describe("a verdict holds together", () => {
  it("has a range with low at most high, nothing when it is no, and $0 low when it is unknown", () => {
    fc.assert(
      fc.property(KNOWN, fc.constantFrom(2025, 2026), (known, year) => {
        for (const r of outcomes(known, year)) {
          if (r.outcome === "no") {
            expect(r.amount).toBeNull();
            expect(r.failed).not.toBeNull();
            expect(r.missing).toEqual([]);
          } else {
            expect(r.failed).toBeNull();
            expect(r.amount!.lowCents).toBeLessThanOrEqual(r.amount!.highCents);
            if (r.outcome === "unknown") expect(r.amount!.lowCents).toBe(0);
          }
          // Everything it still needs is something it does not know, except a residency answer of
          // "not sure", which is asked again.
          for (const m of r.missing) {
            const read = r.read.find((f) => f.key === m.key && f.member === m.member);
            if (read)
              expect([m.key, read.value], `${m.member}/${m.key}`).toEqual([m.key, "unsure"]);
          }
        }
      }),
      RUNS,
    );
  });
});

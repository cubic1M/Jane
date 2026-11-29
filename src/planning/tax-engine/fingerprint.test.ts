import { describe, expect, it } from "vitest";
import { PARAMS_VERSION } from "@/config/tax-params";
import { canonicalJson, expandNeeds, fingerprintOf } from "./fingerprint";
import { householdOf, type FactSeed } from "./household-of";
import { evaluateHousehold } from "./evaluate";
import { TOY_CHILD_RULE, TOY_STUDENT_RULE } from "./toy-rules";
import { figureOf } from "./trace";

const OPTS = {
  magiCents: figureOf("magi", 0, "none"),
  earnedCents: figureOf("earned", 0, "none"),
  taxBeforeCreditsCents: figureOf("tax", 0, "none"),
};

const BASE: FactSeed[] = [
  { key: "residency.status", value: "citizen_or_green_card" },
  { key: "person.half_time", value: true },
  { key: "filing.status", value: "single" },
];

const printOf = (seeds: FactSeed[], taxYear = 2026, rule = TOY_STUDENT_RULE) =>
  evaluateHousehold(householdOf({ taxYear, facts: seeds }), OPTS, [rule])[0].fingerprint;

describe("a verdict's fingerprint", () => {
  it("is a sha256 and is the same for the same record", () => {
    expect(printOf(BASE)).toMatch(/^[0-9a-f]{64}$/);
    expect(printOf(BASE)).toBe(printOf([...BASE].reverse()));
  });

  it("is unchanged by a fact the rule does not need", () => {
    const before = printOf(BASE);
    expect(printOf([...BASE, { key: "income.tips_qualified", value: 123_00 }])).toBe(before);
    expect(printOf([...BASE, { key: "person.blind", value: true }])).toBe(before);
    expect(printOf([...BASE, { key: "member.disabled", member: "child:a", value: true }])).toBe(
      before,
    );
  });

  it("changes when a needed fact changes, or is learned", () => {
    const before = printOf(BASE);
    expect(
      printOf(BASE.map((f) => (f.key === "person.half_time" ? { ...f, value: false } : f))),
    ).not.toBe(before);
    expect(printOf(BASE.filter((f) => f.key !== "filing.status"))).not.toBe(before);
    // The residency status and its first year are needs of a rule for residents only.
    expect(printOf([...BASE, { key: "residency.first_visa_year", value: 2023 }])).not.toBe(before);
  });

  it("does not care where a needed fact came from, only its value", () => {
    expect(printOf(BASE.map((f) => ({ ...f, origin: "document" as const })))).toBe(printOf(BASE));
  });

  it("changes with the rule's id and version, the year, and the year's figures", () => {
    const before = printOf(BASE);
    expect(printOf(BASE, 2025)).not.toBe(before);
    const h = householdOf({ taxYear: 2026, facts: BASE });
    const args = {
      ruleId: "toy.student",
      version: 1,
      taxYear: 2026,
      paramsVersion: PARAMS_VERSION["2026"],
      household: h,
      needs: [{ key: "person.half_time" as const }],
    };
    const same = fingerprintOf(args);
    expect(fingerprintOf({ ...args, ruleId: "toy.other" })).not.toBe(same);
    expect(fingerprintOf({ ...args, version: 2 })).not.toBe(same);
    expect(fingerprintOf({ ...args, paramsVersion: "another" })).not.toBe(same);
    expect(PARAMS_VERSION["2026"]).not.toBe(PARAMS_VERSION["2025"]);
  });

  it("a rule open to everyone ignores the residency answer; a rule for residents does not", () => {
    const kid: FactSeed = { key: "member.months_lived_with_you", member: "child:a", value: 12 };
    const members = [{ key: "child:a", label: "Child 1", relationship: "child" }];
    const childPrint = (extra: FactSeed[]) =>
      evaluateHousehold(householdOf({ taxYear: 2026, members, facts: [kid, ...extra] }), OPTS, [
        TOY_CHILD_RULE,
      ])[0].fingerprint;
    expect(childPrint([{ key: "residency.status", value: "student_visa" }])).toBe(childPrint([]));
    expect(printOf([{ ...BASE[0], value: "student_visa" }, ...BASE.slice(1)])).not.toBe(
      printOf(BASE),
    );
  });

  it("an each_member need follows the members: a new member changes it", () => {
    const one = [{ key: "child:a", label: "Child 1", relationship: "child" }];
    const two = [...one, { key: "child:b", label: "Child 2", relationship: "child" }];
    const print = (members: typeof one) =>
      evaluateHousehold(householdOf({ taxYear: 2026, members }), OPTS, [TOY_CHILD_RULE])[0]
        .fingerprint;
    expect(print(two)).not.toBe(print(one));
    expect(print(one)).toBe(print(one.slice()));
  });
});

describe("expandNeeds and canonicalJson", () => {
  it("expands each_member to the members of that relationship, sorted, without repeats", () => {
    const h = householdOf({
      taxYear: 2026,
      members: [
        { key: "child:b", label: "B", relationship: "child" },
        { key: "relative:count-1", label: "R", relationship: "relative" },
        { key: "child:a", label: "A", relationship: "child" },
      ],
    });
    const slots = expandNeeds(h, [
      { key: "member.disabled", member: "each_member", relationship: "child" },
      { key: "member.disabled", member: "child:a" },
      { key: "filing.status" },
    ]);
    expect(slots.map((s) => `${s.member}/${s.key}`)).toEqual([
      "child:a/member.disabled",
      "child:b/member.disabled",
      "self/filing.status",
    ]);
  });

  it("writes an object the same whatever order its keys were added in", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe(
      canonicalJson({ a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 }),
    );
    expect(canonicalJson(undefined)).toBe("null");
    expect(canonicalJson({ a: undefined })).toBe("{}");
  });
});

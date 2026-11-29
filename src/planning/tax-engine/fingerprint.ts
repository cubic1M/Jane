import { createHash } from "node:crypto";
import { fact, membersOf, type TaxHousehold } from "@/planning/tax-engine/facts";
import { EACH_MEMBER, type Need } from "@/planning/tax-engine/rule";

// What a verdict depends on (tax roadmap 1.8, step T11). The fingerprint of a verdict is a sha256
// over the rule's id and version, the tax year, the year's parameter fingerprint, and the values of
// only the facts the rule needs. A new transaction, or any fact the rule does not read, leaves it
// unchanged; a needed fact changing, or a figure of the year's law changing, changes it. T12 stores
// it, so a finding that did not change is not shown again.
//
// It does not cover the three figures of the estimator's first pass (MAGI, earned income, tax
// before credits) that a rule's amount may read: they move with transactions, and the roadmap wants
// a new transaction to change nothing here. The stored amount is re-priced on every evaluation, and
// T12 compares amounts (TAX_FINDING_RENOTIFY), not fingerprints, to decide whether to say it again.

export type FactSlot = Readonly<{ key: Need["key"]; member: string }>;

export const slotId = (s: FactSlot) => `${s.member}/${s.key}`;

// The facts a list of needs stands for in this household: "each_member" is one slot per member still
// in the household (of the named relationship, if one is named). Sorted and without repeats.
export function expandNeeds(h: TaxHousehold, needs: readonly Need[]): FactSlot[] {
  const slots = new Map<string, FactSlot>();
  for (const n of needs) {
    const members =
      n.member === EACH_MEMBER
        ? membersOf(h, n.relationship).map((m) => m.key)
        : [n.member ?? "self"];
    for (const member of members) slots.set(slotId({ key: n.key, member }), { key: n.key, member });
  }
  return [...slots.values()].sort((a, b) => (slotId(a) < slotId(b) ? -1 : 1));
}

// JSON with object keys in order, so the same value always gives the same text.
export function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function fingerprintOf(args: {
  ruleId: string;
  version: number;
  taxYear: number;
  paramsVersion: string;
  household: TaxHousehold;
  needs: readonly Need[];
}): string {
  const values = expandNeeds(args.household, args.needs).map((s) => [
    slotId(s),
    // An unknown fact is its own value (null): learning it changes the fingerprint.
    fact(args.household, s.key, s.member).value ?? null,
  ]);
  const text = canonicalJson([args.ruleId, args.version, args.taxYear, args.paramsVersion, values]);
  return createHash("sha256").update(text).digest("hex");
}

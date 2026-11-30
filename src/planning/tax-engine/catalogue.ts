import { SUPPORTED_TAX_YEARS } from "@/config/tax-params";
import type { TaxRule } from "@/planning/tax-engine/rule";
import { EDUCATION_RULES } from "@/planning/tax-engine/rules/education";

// The registry of tax rules (tax roadmap 1.4, step T11). The credit steps (T14 to T19) add theirs,
// one file each under src/planning/tax-engine/rules/ (T14: education.ts); a rule is added to TAX_RULES here
// and, if it is a credit, to CREDIT_ORDER. A rule with no bench case for each year it applies to
// fails src/tax-bench/coverage.test.ts: no rule ships without a case.
export const TAX_RULES: readonly TaxRule[] = [...EDUCATION_RULES];

// The form lines a credit lands on, in the order the return uses them (T13). Read at Form 1040 (2025)
// and its instructions, and the Schedule 8812 instructions' Credit Limit Worksheet A, 2026-11-29:
// the child tax credit (1040 line 19) is limited to the tax on line 18 LESS Schedule 3 lines 1 to 4
// (foreign tax, child and dependent care, education, saver's), so those credits use the tax first.
// The credits the estimator works out itself (the child tax credit, the earned income credit) sit in
// the list so a rule's line can be placed before or after them.
export const CREDIT_LINES = [
  "schedule3.2", // child and dependent care (Form 2441)
  "schedule3.3", // education credits, nonrefundable part (Form 8863)
  "schedule3.4", // saver's credit (Form 8880)
  "1040.19", // child tax credit and credit for other dependents (the estimator's own)
  "1040.27", // earned income credit (the estimator's own)
  "1040.28", // additional child tax credit (the estimator's own)
  "1040.29", // American opportunity credit, refundable part (Form 8863)
] as const;
export type CreditLineId = (typeof CREDIT_LINES)[number];
// Nonrefundable rule credits on a line before this one use the tax first; the child tax credit takes
// what is left.
export const CHILD_CREDIT_LINE: CreditLineId = "1040.19";

// Where each credit rule's amount goes: its rule id, the form line of its (nonrefundable) part and a
// plain name for the "Credits Jane counted" line. Empty until the credit steps (T14 to T19) add
// theirs; a credit rule with no entry here is never applied (creditOrderProblems says so).
export type CreditLine = Readonly<{ ruleId: string; line: CreditLineId; label: string }>;
export const CREDIT_ORDER: readonly CreditLine[] = [
  // Form 8863 Part II line 19 goes on Schedule 3 line 3; the American opportunity credit's refundable
  // part (Part I line 8, 1040 line 29) rides on the same rule's refundableCents.
  { ruleId: "aotc", line: "schedule3.3", label: "American opportunity credit" },
  { ruleId: "llc", line: "schedule3.3", label: "lifetime learning credit" },
];

const CREDIT_KINDS: readonly string[] = [
  "credit_nonrefundable",
  "credit_refundable",
  "credit_split",
];

// What is wrong with CREDIT_ORDER against a set of rules (empty when sound): every credit rule has
// exactly one entry, every entry is a credit rule, and the lines are real and in order.
export function creditOrderProblems(
  rules: readonly TaxRule[],
  order: readonly CreditLine[] = CREDIT_ORDER,
): string[] {
  const problems: string[] = [];
  const kinds = new Map(rules.map((r) => [r.id, r.kind]));
  const seen = new Set<string>();
  let last = -1;
  for (const e of order) {
    if (seen.has(e.ruleId)) problems.push(`${e.ruleId}: placed twice in CREDIT_ORDER`);
    seen.add(e.ruleId);
    const kind = kinds.get(e.ruleId);
    if (kind === undefined) problems.push(`${e.ruleId}: in CREDIT_ORDER but not a rule`);
    else if (!CREDIT_KINDS.includes(kind)) problems.push(`${e.ruleId}: not a credit`);
    const at = CREDIT_LINES.indexOf(e.line);
    if (at < 0) problems.push(`${e.ruleId}: no such line ${e.line}`);
    if (at < last) problems.push(`${e.ruleId}: out of form-line order`);
    last = Math.max(last, at);
  }
  for (const r of rules)
    if (CREDIT_KINDS.includes(r.kind) && !seen.has(r.id))
      problems.push(`${r.id}: a credit with no place in CREDIT_ORDER`);
  return problems;
}

// What is wrong with a set of rules, as sentences (empty when sound): used by the catalogue's own
// test and by the toy rules' tests, so a bad rule fails before it is ever evaluated.
export function catalogueProblems(rules: readonly TaxRule[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  // A card's id is taxes:<topic>:<year>, so two rules cannot share a topic in one year.
  const cardIds = new Map<string, string[]>();
  for (const r of rules) {
    if (ids.has(r.id)) problems.push(`${r.id}: id used twice`);
    ids.add(r.id);
    if (r.name.trim() === "") problems.push(`${r.id}: no name for the wording`);
    if (r.topic)
      for (const y of r.years) {
        const card = `${r.topic}:${y}`;
        // Two rules that exclude each other (one student's choice of credit) may share a card: only
        // one of them can have a verdict worth showing. Every earlier owner is checked.
        for (const other of cardIds.get(card) ?? []) {
          const otherRule = rules.find((x) => x.id === other);
          const exclusive =
            otherRule !== undefined &&
            (r.excludes ?? []).includes(otherRule.id) &&
            (otherRule.excludes ?? []).includes(r.id);
          if (other !== r.id && !exclusive)
            problems.push(`${r.id}: topic ${r.topic} is ${other}'s too for ${y}: one card each`);
        }
        cardIds.set(card, [...(cardIds.get(card) ?? []), r.id]);
      }
    if (r.jurisdiction !== "US") problems.push(`${r.id}: only US rules until the state steps`);
    if (r.years.length === 0) problems.push(`${r.id}: applies to no year`);
    for (const y of r.years)
      if (!(SUPPORTED_TAX_YEARS as readonly number[]).includes(y))
        problems.push(`${r.id}: no figures for ${y}`);
    if (r.conditions.length === 0) problems.push(`${r.id}: no conditions`);
    const conditionIds = r.conditions.map((c) => c.id);
    if (new Set(conditionIds).size !== conditionIds.length)
      problems.push(`${r.id}: a condition id is used twice`);
    if (!r.citation.url.startsWith("https://")) problems.push(`${r.id}: citation is not https`);
  }
  for (const r of rules)
    for (const other of r.excludes ?? [])
      if (!ids.has(other)) problems.push(`${r.id}: excludes ${other}, which is not a rule`);
  return problems;
}

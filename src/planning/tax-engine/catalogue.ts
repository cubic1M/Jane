import { SUPPORTED_TAX_YEARS } from "@/config/tax-params";
import type { TaxRule } from "@/planning/tax-engine/rule";

// The registry of tax rules (tax roadmap 1.4, step T11). Empty until the credit steps (T14 to T19)
// add theirs, one file each under src/planning/tax-engine/rules/; a rule is added to TAX_RULES here
// and, if it is a credit, to CREDIT_ORDER. A rule with no bench case for each year it applies to
// fails src/tax-bench/coverage.test.ts: no rule ships without a case.
export const TAX_RULES: readonly TaxRule[] = [];

// The order the credits are applied in on the return (form-line order, T13): each entry is a rule id
// and the form line it lands on. A stub until T13 fills it from Form 1040 and Schedule 3.
export type CreditLine = Readonly<{ ruleId: string; line: string }>;
export const CREDIT_ORDER: readonly CreditLine[] = [];

// What is wrong with a set of rules, as sentences (empty when sound): used by the catalogue's own
// test and by the toy rules' tests, so a bad rule fails before it is ever evaluated.
export function catalogueProblems(rules: readonly TaxRule[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  // A card's id is taxes:<topic>:<year>, so two rules cannot share a topic in one year.
  const cardIds = new Map<string, string>();
  for (const r of rules) {
    if (ids.has(r.id)) problems.push(`${r.id}: id used twice`);
    ids.add(r.id);
    if (r.name.trim() === "") problems.push(`${r.id}: no name for the wording`);
    if (r.topic)
      for (const y of r.years) {
        const card = `${r.topic}:${y}`;
        const other = cardIds.get(card);
        if (other && other !== r.id)
          problems.push(`${r.id}: topic ${r.topic} is ${other}'s too for ${y}: one card each`);
        cardIds.set(card, r.id);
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

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOWED_SOURCE_HOSTS } from "@/config/tax-params";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import { householdOf } from "@/planning/tax-engine/household-of";
import type { RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { figureOf } from "@/planning/tax-engine/trace";
import type { RuleCase } from "./types";

// The rule side of the accuracy bench (T11): a case says what one rule must answer for one household,
// where the answer comes from, and the coverage rule is "no rule ships without a case for each year
// it applies to".

const RULE_CASES_DIR = join(__dirname, "rule-cases");

export function loadRuleCases(year: number): RuleCase[] {
  const dir = join(RULE_CASES_DIR, String(year));
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .flatMap((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as RuleCase[]);
}

export const sourceHostOk = (url: string): boolean => {
  const u = new URL(url);
  return (
    u.protocol === "https:" &&
    ALLOWED_SOURCE_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))
  );
};

// Runs a case through the engine and lists what differs from what it expects, as sentences (empty
// when it passes). The undeclared facts of a rule always count as a difference.
export function ruleCaseProblems(
  c: RuleCase,
  rules: readonly TaxRule[] = TAX_RULES,
): { result: RuleResult | null; problems: string[] } {
  const h = householdOf({ taxYear: c.taxYear, facts: c.facts, members: c.members });
  const f = c.figures ?? {};
  const results = evaluateHousehold(
    h,
    {
      magiCents: figureOf("magi", f.magiCents ?? 0, "case"),
      earnedCents: figureOf("earned", f.earnedCents ?? 0, "case"),
      taxBeforeCreditsCents: figureOf("taxBeforeCredits", f.taxBeforeCreditsCents ?? 0, "case"),
    },
    rules,
  );
  const result = results.find((r) => r.ruleId === c.ruleId) ?? null;
  if (!result) return { result, problems: [`${c.id}: rule ${c.ruleId} did not run`] };
  const problems: string[] = [];
  const want = c.expected;
  const differs = (what: string, got: unknown, wanted: unknown) => {
    if (JSON.stringify(got) !== JSON.stringify(wanted))
      problems.push(
        `${c.id}: ${what} is ${JSON.stringify(got)}, expected ${JSON.stringify(wanted)}`,
      );
  };
  differs("outcome", result.outcome, want.outcome);
  if (want.lowCents !== undefined) differs("low end", result.amount?.lowCents, want.lowCents);
  if (want.highCents !== undefined) differs("high end", result.amount?.highCents, want.highCents);
  if (want.refundableCents !== undefined)
    differs("refundable part", result.amount?.refundableCents, want.refundableCents);
  if (want.nonrefundableCents !== undefined)
    differs("nonrefundable part", result.amount?.nonrefundableCents, want.nonrefundableCents);
  if (want.claimant !== undefined) differs("claimant", result.claimant, want.claimant);
  if (want.missing)
    differs(
      "missing facts",
      result.missing.map((m) => `${m.member}/${m.key}`),
      want.missing,
    );
  if (want.failed !== undefined)
    differs("failed condition", result.failed?.conditionId, want.failed);
  if (result.undeclared.length) problems.push(`${c.id}: reads undeclared ${result.undeclared}`);
  return { result, problems };
}

// What the cases do not cover: a rule with no case for a year it applies to, and a case for a rule
// that does not exist or does not apply that year.
export function ruleCoverageGaps(rules: readonly TaxRule[], cases: readonly RuleCase[]): string[] {
  const gaps: string[] = [];
  for (const r of rules)
    for (const y of r.years)
      if (!cases.some((c) => c.ruleId === r.id && c.taxYear === y))
        gaps.push(`rule ${r.id} has no bench case for ${y}`);
  for (const c of cases) {
    const rule = rules.find((r) => r.id === c.ruleId);
    if (!rule) gaps.push(`case ${c.id}: no rule ${c.ruleId}`);
    else if (!rule.years.includes(c.taxYear))
      gaps.push(`case ${c.id}: rule ${c.ruleId} does not apply to ${c.taxYear}`);
  }
  return gaps;
}

import type { PrismaClient } from "@/generated/prisma/client";
import { NoTaxParamsError } from "@/config/tax-params";
import { db as defaultClient } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { cachedRead } from "@/lib/read-cache";
import { log } from "@/lib/log";
import { loadTaxHousehold } from "@/lib/tax-facts/load";
import {
  earnedIncomeCents,
  type EstimateInput,
  type RuleCredits,
  type TaxEstimate,
} from "@/planning/tax-estimate";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import { evaluateHousehold } from "@/planning/tax-engine/evaluate";
import type { RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { figureOf } from "@/planning/tax-engine/trace";

// The estimate takes rule results (tax roadmap 1.5, step T13). The loader runs the estimate once with
// no credits, which gives the figures the rules price on (AGI as the income the phase-outs read,
// earned income, the tax before credits: Form 1040 line 18); the rule engine prices every credit on
// those; and the estimate runs again with the results. With no rule for the year there is no second
// run and no household read, so the estimate is the one it always was.

// The figures of the first pass, as the engine takes them.
export const firstPassFigures = (first: TaxEstimate, input: EstimateInput) => ({
  magiCents: figureOf("magi", first.agiCents, "AGI of the estimate before any rule credit"),
  earnedCents: figureOf(
    "earned",
    earnedIncomeCents(
      input.income,
      Math.max(0, input.income.selfEmploymentCents),
      first.adjustments.halfSelfEmploymentTaxCents,
    ),
    "wages + net self-employment - half the self-employment tax",
  ),
  taxBeforeCreditsCents: figureOf(
    "tax_before_credits",
    first.incomeTaxCents + first.amtCents,
    "income tax + AMT (Form 1040 line 18) before any credit",
  ),
});

// The rule verdicts for the estimate's year; none when no rule applies to it or the engine fails (a
// failing rule must not take the estimate down: it is logged and the estimate goes without credits).
export async function ruleResultsFor(
  userId: string,
  first: TaxEstimate,
  input: EstimateInput,
  {
    client,
    now,
    rules = TAX_RULES,
  }: { client?: PrismaClient; now?: Date; rules?: readonly TaxRule[] },
): Promise<RuleResult[]> {
  if (!rules.some((r) => r.years.includes(input.year))) return [];
  try {
    // Read once per piece of work (src/lib/read-cache.ts): the estimate is asked for many times in one.
    // The household is only read from here, never changed.
    const household = await cachedRead(
      `taxHousehold:${userId}:${input.year}:${now ? now.toISOString().slice(0, 10) : ""}`,
      client ?? defaultClient,
      () => loadTaxHousehold(userId, input.year, { client, now }),
    );
    return evaluateHousehold(household, firstPassFigures(first, input), rules);
  } catch (e) {
    if (e instanceof NoTaxParamsError) throw e;
    log.error("tax_rules_failed", {
      year: input.year,
      error: e instanceof Error ? e.message : "?",
    });
    return [];
  }
}

const dollars = (cents: number) => formatCents(cents);

// W-E: what the estimate counted from the rules, and what it left out because it can't tell yet.
// Estimates and "may" only; it never tells the person to do anything.
export function creditsCountedLines(credits: RuleCredits | undefined): string[] {
  if (!credits) return [];
  const lines: string[] = [];
  const counted = credits.applied.filter((a) => a.nonrefundableUsedCents + a.refundableCents > 0);
  if (counted.length > 0)
    lines.push(
      `Credits Jane counted: ${counted
        .map((a) => `${a.label} ${dollars(a.nonrefundableUsedCents + a.refundableCents)}`)
        .join(", ")}.`,
    );
  const countedIds = new Set(counted.map((a) => a.ruleId));
  const maybe = credits.mostCredits?.applied.filter(
    (a) => a.nonrefundableUsedCents + a.refundableCents > 0 && !countedIds.has(a.ruleId),
  );
  if (maybe && maybe.length > 0)
    lines.push(
      `Jane did not count ${maybe.map((a) => a.label).join(", ")}: it can't tell yet whether ${maybe.length === 1 ? "it applies" : "they apply"}, and ${maybe.length === 1 ? "it" : "they"} may lower the tax.`,
    );
  return lines;
}

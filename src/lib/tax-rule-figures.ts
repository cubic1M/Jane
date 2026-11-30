import type { PrismaClient } from "@/generated/prisma/client";
import { log } from "@/lib/log";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import type { EvaluateOptions } from "@/planning/tax-engine/evaluate";
import type { TaxHousehold } from "@/planning/tax-engine/facts";
import type { TaxRule } from "@/planning/tax-engine/rule";
import { defaultTaxYear } from "@/planning/tax-pack";

// What the credit rules price on, per tax year (tax roadmap T14, closing T13's note): the estimate's
// own first pass, so a card and the estimate cannot disagree about a phase-out. Worked out only for
// a year in which some rule reads the figures for this household (`TaxRule.relevant`: a person with
// no tuition has no education credit to price), so most people cost nothing extra. A year whose
// estimate cannot be made is left out and logged: its credit rules are then not run (findings.ts),
// never priced on $0.
export async function loadTaxFigures(
  userId: string,
  households: Readonly<Record<number, TaxHousehold>>,
  {
    client,
    now,
    rules = TAX_RULES,
  }: { client?: PrismaClient; now?: Date; rules?: readonly TaxRule[] },
): Promise<Record<number, EvaluateOptions>> {
  const out: Record<number, EvaluateOptions> = {};
  for (const h of Object.values(households)) {
    if (!rules.some((r) => r.years.includes(h.taxYear) && r.relevant?.(h) === true)) continue;
    try {
      // The usual year is the estimate's own default; another year (January to April) is asked for.
      const asked = h.taxYear === defaultTaxYear(h.today) ? undefined : h.taxYear;
      const view = await loadTaxEstimate(userId, { client, now, year: asked });
      if (view.year === h.taxYear) out[h.taxYear] = view.ruleFigures;
    } catch (error) {
      log.warn("tax rule figures: the estimate could not be made", {
        year: h.taxYear,
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  }
  return out;
}

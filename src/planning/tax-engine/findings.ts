import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import { evaluateHousehold, type EvaluateOptions } from "@/planning/tax-engine/evaluate";
import type { TaxHousehold } from "@/planning/tax-engine/facts";
import type { RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { figureOf } from "@/planning/tax-engine/trace";

// Running the rules for a household once per scan (tax roadmap 1.8, step T12): the detectors that
// turn verdicts into cards and the store that keeps them (src/lib/tax-findings.ts) read the same
// results, so the engine runs once per household however many rules have a card. Pure.

// The three figures a rule's amount may read (MAGI, earned income, tax before credits) come from a
// first estimator pass without credits. That pass is T13's; until it is wired a rule that reads one
// of them prices it as $0, so a credit found today is priced from the facts alone. The catalogue
// has no rule that reads them yet (T14 on), and T13 replaces this default.
const NOT_ESTIMATED = (id: string) =>
  figureOf(id, 0, "not estimated yet: the estimate does not feed the rules until step T13");

export const DEFAULT_FIGURES: EvaluateOptions = {
  magiCents: NOT_ESTIMATED("magi"),
  earnedCents: NOT_ESTIMATED("earned_income"),
  taxBeforeCreditsCents: NOT_ESTIMATED("tax_before_credits"),
};

// The figures a household's rules are priced on (T14): the estimate's own, per tax year, when the
// scan built them (ProfileInput.taxFigures). A year with none, while a rule reads them for this
// household (`relevant`), gets null: the verdict is not worked out rather than priced on $0, which
// would show a credit to someone whose income ends it. With no figures supplied at all (the
// pre-T13 callers and the engine's own tests) the stand-ins stand, as before.
export function figuresFor(
  h: TaxHousehold,
  rules: readonly TaxRule[],
  supplied: Readonly<Record<number, EvaluateOptions>> | undefined,
): EvaluateOptions | null {
  const given = supplied?.[h.taxYear];
  if (given) return given;
  if (supplied === undefined) return DEFAULT_FIGURES;
  return rules.some((r) => r.years.includes(h.taxYear) && r.relevant?.(h) === true)
    ? null
    : DEFAULT_FIGURES;
}

// One entry per household object: a scan builds its households once, so the object is the key. The
// results depend on the rules and figures too, so those are checked as well, and a different set
// re-runs the engine rather than answering from the cache.
type Cached = { rules: readonly TaxRule[]; figures: EvaluateOptions; results: RuleResult[] };
const memo = new WeakMap<TaxHousehold, Cached>();

// Every rule's verdict for the household's tax year. Throws NoTaxParamsError for a year with no
// figures, as evaluateHousehold does.
export function evaluateOnce(
  h: TaxHousehold,
  rules: readonly TaxRule[] = TAX_RULES,
  figures: EvaluateOptions = DEFAULT_FIGURES,
): RuleResult[] {
  const hit = memo.get(h);
  if (hit && hit.rules === rules && hit.figures === figures) return hit.results;
  const results = evaluateHousehold(h, figures, rules);
  memo.set(h, { rules, figures, results });
  return results;
}

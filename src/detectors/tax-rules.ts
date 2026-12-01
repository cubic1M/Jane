import { SUPPORTED_TAX_YEARS } from "@/config/tax-params";
import { taxFactSpec } from "@/config/tax-facts";
import { KEYS_OF_TOLD } from "@/lib/tax-facts/told";
import { FACT_KEYS, type FactKey } from "@/profile/facts";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import { evaluateOnce, figuresFor } from "@/planning/tax-engine/findings";
import { GATE_NEEDS } from "@/planning/tax-engine/gate";
import type { EvaluateOptions } from "@/planning/tax-engine/evaluate";
import type { RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { findingConfidence, findingText, type FindingMode } from "@/planning/tax-engine/wording";
import { type Detector, type DetectorContext, type Suggestion, suggestion } from "./contract";

// The bridge from the rule engine to the suggestions (tax roadmap 1.8, step T12): one detector for
// each rule that has a topic, for each tax year the rule applies to. A card is made for exactly two
// verdicts:
//  - "yes": every condition holds on facts Jane knows. A hedged "may fit" with a range (W-H), never
//    "qualifies"; on a demo account a labelled recommendation (W-A).
//  - "unknown" with something to gain and at least one fact the person can be asked for: "can't tell
//    yet", what it needs, no figure (W-N). The missing facts are the detector's `needs`, so the
//    question Jane asks next (src/profile/questions.ts) is one that settles it.
// A "no" shows nothing, and an unknown with nothing to ask or nothing to gain shows nothing either.
// The card's id is taxes:<topic>:<year>, so a no for 2026 does not end the card for 2027.
//
// Pure, like every detector: it reads the household record the profile was built with
// (ProfileInput.taxHouseholds, one per year: src/lib/tax-facts/load.ts) and the engine's results,
// which are worked out once per household (findings.ts). With TAX_RULES empty, which it is until the
// credit steps (T14 on), there are no detectors and nobody sees a change.

const YEAR_OF = (year: number) => (SUPPORTED_TAX_YEARS as readonly number[]).includes(year);

// The told facts (src/profile/facts.ts) whose answer would settle a rule: for each tax fact the rule
// reads, the told fact that writes it (src/lib/tax-facts/told.ts), if there is one.
export function toldNeedsOf(rule: TaxRule): FactKey[] {
  const keys = new Set<string>([
    ...(rule.residentOnly ? GATE_NEEDS.map((n) => n.key) : []),
    ...rule.conditions.flatMap((c) => c.needs.map((n) => n.key)),
    ...rule.amountNeeds.map((n) => n.key),
  ]);
  const told = Object.entries(KEYS_OF_TOLD)
    .filter(([, taxKeys]) => taxKeys.some((k) => keys.has(k)))
    .map(([name]) => name)
    .filter((name): name is FactKey => (FACT_KEYS as readonly string[]).includes(name));
  return told;
}

// Whether a verdict gets a card: yes; or unknown with a high end of at least a dollar and a missing
// fact the person can be asked for. Worth is the high end, in cents.
export function getsCard(result: RuleResult): boolean {
  if (result.outcome === "yes") return true;
  if (result.outcome !== "unknown" || !result.amount) return false;
  return result.amount.highCents >= 100 && result.missing.some((m) => taxFactSpec(m.key).askable);
}

// The verdict with its amount held to what the estimate counts for the credit: the rule's amount is the
// credit's own size (the American opportunity credit is $2,500), the estimate's is what it does for this
// person (a student who owes no tax gets only the refundable 40%). One source: the estimate's.
function pricedLikeEstimate(result: RuleResult, worthCents: number | undefined): RuleResult {
  if (worthCents === undefined || !result.amount || worthCents >= result.amount.highCents)
    return result;
  const worth = Math.max(0, worthCents);
  return {
    ...result,
    amount: {
      ...result.amount,
      highCents: worth,
      lowCents: Math.min(result.amount.lowCents, worth),
    },
  };
}

// The card for one verdict, or null. Exported for the store (src/lib/tax-findings.ts), which asks
// whether a finding was shown, and for the tests.
export function cardFor(
  rule: TaxRule,
  rawResult: RuleResult,
  mode: FindingMode,
  // What the estimate counts for this credit (EvaluateOptions.creditWorthCents), when it has a number.
  estimateWorthCents?: number,
): Suggestion | null {
  const result = pricedLikeEstimate(rawResult, estimateWorthCents);
  if (!rule.topic || !getsCard(result) || !result.amount) return null;
  const text = findingText(rule, result, mode);
  if (!text) return null;
  const confidence = findingConfidence(result);
  return suggestion(
    "taxes",
    rule.topic,
    {
      title: text.title,
      headline: text.headline,
      short: text.short,
      // Ranked by the high end, never shown: a real account's card is a fact card, so its headline
      // names no figure (the chat tests lane's rule); the "why" says "could be about $X".
      factOnly: mode === "real",
      worthCents: result.amount.highCents,
      worthKind: "earns",
      confidence,
      urgency: "later",
      why: text.why,
      action: { label: "See your tax estimate", href: "/taxes" },
    },
    { year: result.taxYear },
  );
}

export type TaxRuleDetectorOptions = Readonly<{
  rules?: readonly TaxRule[];
  figures?: EvaluateOptions;
}>;

// The detectors for a set of rules (the catalogue's, in the app; toy rules, in tests).
export function taxRuleDetectors(options: TaxRuleDetectorOptions = {}): Detector[] {
  const rules = options.rules ?? TAX_RULES;
  return rules.flatMap((rule) => {
    const topic = rule.topic;
    if (!topic) return [];
    const needs = toldNeedsOf(rule);
    return rule.years.filter(YEAR_OF).map((year): Detector => ({
      capability: "taxes",
      topic,
      needs,
      covers: ["tax_plan"],
      detect(ctx: DetectorContext): Suggestion | null {
        const household = ctx.data.taxHouseholds?.[year];
        if (!household) return null;
        const priced = options.figures ?? figuresFor(household, rules, ctx.data.taxFigures);
        if (!priced) return null;
        const result = evaluateOnce(household, rules, priced).find((r) => r.ruleId === rule.id);
        if (!result) return null;
        return cardFor(
          rule,
          result,
          ctx.advice === true ? "demo" : "real",
          priced.creditWorthCents?.[rule.id],
        );
      },
    }));
  });
}

export const TAX_RULE_DETECTORS: readonly Detector[] = taxRuleDetectors();

import { formatWholeDollars } from "@/lib/money";
import type { TaxEstimateView } from "@/lib/tax-estimate";
import { hasNoSign, worthAsking } from "@/planning/tax-engine/credits";
import { TAX_RULES } from "@/planning/tax-engine/catalogue";
import type { FactRef } from "@/planning/tax-engine/trace";
import type { RuleResult, TaxRule } from "@/planning/tax-engine/rule";
import { missingLabels, rangeText } from "@/planning/tax-engine/wording";

// The credits and deductions the rule engine knows, each in one of four plain states (Tax T25, the
// founder's item 3). Pure: it reads the estimate's own rule results (view.input.ruleResults, the same
// verdicts the tax_findings table stores) and what the estimate counted (view.estimate.ruleCredits), so
// a credit shown as "counted" is exactly one that is in the total, and "may fit" and "can't tell yet"
// are never added to it.
//
//   counted      the rule says yes and the estimate takes it off the tax
//   may_fit      the rule says yes, but the estimate does not take it (it goes on someone else's
//                return, the estimate has no place for it yet, or there is no tax left for it)
//   cant_tell    one or more answers are missing: the first one is named
//   doesnt_fit   a condition fails: the reason, in one line, with its source

export type CreditState = "counted" | "may_fit" | "cant_tell" | "doesnt_fit";

export const CREDIT_STATES: readonly CreditState[] = [
  "counted",
  "may_fit",
  "cant_tell",
  "doesnt_fit",
];

export type CreditCard = {
  ruleId: string;
  name: string;
  state: CreditState;
  // In the estimate (counted only): what comes off the tax and what is paid back.
  countedCents: number;
  // "about $400" or "about $200 to $2,500", for a verdict that has an amount.
  range: string | null;
  // The high end, in cents, for the "could change the estimate by" sum (never counted).
  highCents: number;
  // One line: why it is in this state.
  reason: string;
  // What would settle it: the first missing answer (cant_tell), or what to compare (may_fit).
  need: string | null;
  // How many more answers it waits for after the first.
  moreNeeded: number;
  source: { title: string; url: string };
  // The facts the verdict read, for opening the card.
  facts: readonly FactRef[];
};

export type CreditsView = {
  year: number;
  cards: CreditCard[];
  // Up to this much more could come off the tax if the "may fit" and "can't tell yet" ones turn out to
  // apply: the estimate's own figure for it (view.estimate.ruleCredits.mostCredits), else 0.
  couldChangeCents: number;
  // Nothing to show: no rule knows this year.
  empty: boolean;
};

const nameOf = (rule: TaxRule | undefined, id: string) => {
  const name = rule?.name ?? id;
  return name.charAt(0).toUpperCase() + name.slice(1);
};

export function buildCredits(
  view: TaxEstimateView,
  rules: readonly TaxRule[] = TAX_RULES,
): CreditsView {
  const results: readonly RuleResult[] = view.input.ruleResults ?? [];
  const credits = view.estimate.ruleCredits;
  const applied = new Map((credits?.applied ?? []).map((a) => [a.ruleId, a]));
  const forOthers = new Set((credits?.forOthers ?? []).map((o) => o.ruleId));
  const unplaced = new Set(credits?.unplaced ?? []);

  const cards: CreditCard[] = results.map((r) => {
    const rule = rules.find((x) => x.id === r.ruleId);
    const source = rule?.citation ?? { title: "The IRS's rules", url: "https://www.irs.gov" };
    const high = r.amount?.highCents ?? 0;
    const range =
      r.amount && r.amount.highCents > 0 ? rangeText(r.amount.lowCents, r.amount.highCents) : null;
    const base = {
      ruleId: r.ruleId,
      name: nameOf(rule, r.ruleId),
      range,
      highCents: r.outcome === "no" ? 0 : high,
      source,
      facts: r.read,
      need: null as string | null,
      moreNeeded: 0,
      countedCents: 0,
    };
    if (r.outcome === "no")
      return {
        ...base,
        state: "doesnt_fit" as const,
        range: null,
        reason: r.failed?.text ?? "A condition for it is not met this year.",
      };
    if (hasNoSign(r))
      // No tuition seen and no student fact told: folded with the ones that don't fit, no amount.
      return {
        ...base,
        state: "doesnt_fit" as const,
        range: null,
        highCents: 0,
        reason: "Doesn't fit so far: Jane has seen no tuition or other education payment.",
      };
    if (r.outcome === "unknown") {
      const waiting = missingLabels(r.missing);
      // A fact nobody can be asked for yet keeps no amount on the page.
      const shown = worthAsking(r) ? {} : { range: null, highCents: 0 };
      return {
        ...base,
        ...shown,
        state: "cant_tell" as const,
        reason: "Jane can't tell yet: it is waiting for an answer.",
        need: waiting[0] ?? "One more answer",
        moreNeeded: Math.max(0, waiting.length - 1),
      };
    }
    // The verdict is yes.
    const a = applied.get(r.ruleId);
    const counted = a ? a.nonrefundableUsedCents + a.refundableCents : 0;
    if (counted > 0)
      return {
        ...base,
        state: "counted" as const,
        countedCents: counted,
        reason: `In your estimate: ${formatWholeDollars(counted)} off your tax.`,
      };
    const why = forOthers.has(r.ruleId)
      ? "It goes on the return of the person who can list you, so it is not in yours."
      : unplaced.has(r.ruleId) || !applied.has(r.ruleId)
        ? "Jane does not add this kind into the estimate yet."
        : "There is no tax left for it to take off.";
    return {
      ...base,
      state: "may_fit" as const,
      reason: `May fit: ${range ?? "an amount"}. ${why}`,
      need: "Compare it with the form's instructions",
    };
  });

  return {
    year: view.year,
    cards,
    couldChangeCents: Math.max(
      0,
      (credits?.mostCredits?.refundCents ?? view.estimate.refundCents) - view.estimate.refundCents,
    ),
    empty: results.length === 0,
  };
}

export const cardsIn = (v: CreditsView, state: CreditState) =>
  v.cards.filter((c) => c.state === state);

import { CHILD_CREDIT_LINE, CREDIT_LINES, type CreditLine, type CreditLineId } from "./catalogue";
import type { FederalParams } from "@/config/tax-params";
import { taxFactSpec } from "@/config/tax-facts";
import type { AmountResult, RuleResult } from "./rule";
import { repriceEducation } from "./rules/education";

// How rule credits enter the estimate (tax roadmap 1.5, step T13). Pure: a rule's result in, the
// cents each credit takes from the tax and the cents it pays back out. The amounts are the rule's own
// (result.amount), read here and never recomputed, so a card and the estimate cannot disagree on a
// credit: they are the same number.
//
// Two ends, because a rule can say "cannot tell yet":
//  - "sure": what Jane is sure of: a rule that says yes counts its low end, one that cannot tell yet
//    counts nothing. This is the estimate's point figure.
//  - "most": everything that might apply: yes and cannot-tell-yet both at their high end.
// A credit that goes on someone else's return (a parent's: claimant "claiming_person") is never
// counted, at either end. A credit rule with no place in CREDIT_ORDER is never counted either, and
// is listed in `unplaced`.

export type CreditEnd = "sure" | "most";

export type CreditItem = Readonly<{
  ruleId: string;
  line: CreditLineId;
  label: string;
  // The whole credit at this end, and its two parts (they add up to it).
  amountCents: number;
  nonrefundableCents: number;
  refundableCents: number;
}>;

export type ForOthers = Readonly<{ ruleId: string; label: string; amountCents: number }>;

export type PlacedCredits = Readonly<{
  // In CREDIT_ORDER's order.
  items: readonly CreditItem[];
  forOthers: readonly ForOthers[];
  unplaced: readonly string[];
}>;

// A credit with no sign it could apply to this person: Jane has seen no education payment and been told
// no student fact, so there is nothing to price (a family, a freelancer, a borrower). Not counted
// anywhere; the Taxes page folds it as "doesn't fit so far".
const NO_SIGN: Readonly<Record<string, (r: RuleResult) => boolean>> = {
  aotc: noSignOfEducation,
  llc: noSignOfEducation,
};

function noSignOfEducation(r: RuleResult): boolean {
  return (
    r.outcome === "unknown" &&
    r.missing.some((m) => m.key === "edu.qualified_expenses_paid") &&
    !r.read.some((f) => f.key === "person.half_time" && f.value !== null && f.value !== undefined)
  );
}

export const hasNoSign = (r: RuleResult): boolean => NO_SIGN[r.ruleId]?.(r) === true;

// Whether a "can't tell yet" verdict is one the person can settle today: some fact it waits for can be
// asked, and there is a sign it could apply. Without that it shows no amount and adds nothing to
// "could change by up to" (a fact nobody asks would keep an amount on the page forever).
export const worthAsking = (r: RuleResult): boolean =>
  r.outcome !== "unknown" || (!hasNoSign(r) && r.missing.some((m) => taxFactSpec(m.key).askable));

// What a rule's credit is at an end.
export function creditAt(r: RuleResult, end: CreditEnd): number {
  if (!r.amount || r.outcome === "no") return 0;
  if (!worthAsking(r)) return 0;
  if (end === "sure") return r.outcome === "yes" ? r.amount.lowCents : 0;
  return r.amount.highCents;
}

// A credit split into the part that comes off the tax and the part that is paid back. A split
// credit's parts are of the high end (rule.ts); at a lower amount the refundable part only counts
// once the amount passes the nonrefundable part, so money paid back is counted only when Jane is sure.
export function splitCredit(r: RuleResult, amountCents: number) {
  if (r.kind === "credit_refundable")
    return { nonrefundableCents: 0, refundableCents: amountCents };
  if (r.kind !== "credit_split" || !r.amount)
    return { nonrefundableCents: amountCents, refundableCents: 0 };
  const refundableHigh = r.amount.refundableCents ?? 0;
  const nonrefundableHigh = r.amount.nonrefundableCents ?? r.amount.highCents - refundableHigh;
  const refundable = Math.min(refundableHigh, Math.max(0, amountCents - nonrefundableHigh));
  return { nonrefundableCents: amountCents - refundable, refundableCents: refundable };
}

const CREDIT_KINDS = new Set(["credit_nonrefundable", "credit_refundable", "credit_split"]);

// The rules whose amount depends on income, with the pure function that prices the same credit at
// another AGI from the data the amount carries (AmountResult.repricing).
const REPRICERS: Readonly<
  Record<string, (p: FederalParams, a: AmountResult, magiCents: number) => AmountResult>
> = { aotc: repriceEducation, llc: repriceEducation };

// A verdict priced at another AGI. The verdict itself (yes, unknown) is kept: only the cents move,
// so a what-if that moves income inside a credit's phase-out prices it at the new income. A verdict
// of "no" was settled at the original income and stays no (it is never placed).
export function repriceCredit(r: RuleResult, p: FederalParams, magiCents: number): RuleResult {
  const reprice = REPRICERS[r.ruleId];
  if (!reprice || !r.amount?.repricing) return r;
  const amount = reprice(p, r.amount, magiCents);
  // Not knowing whether it applies means it might be nothing, as the engine said when it first priced it.
  return { ...r, amount: r.outcome === "unknown" ? { ...amount, lowCents: 0 } : amount };
}

export function placeRuleCredits(
  results: readonly RuleResult[],
  order: readonly CreditLine[],
  end: CreditEnd,
  // The estimate's own AGI and year figures: when given, income-sensitive credits are priced at it.
  at?: Readonly<{ p: FederalParams; magiCents: number }>,
): PlacedCredits {
  const credits = results
    .filter((r) => CREDIT_KINDS.has(r.kind) && r.outcome !== "no")
    .map((r) => (at ? repriceCredit(r, at.p, at.magiCents) : r));
  const items: CreditItem[] = [];
  const forOthers: ForOthers[] = [];
  const placedIds = new Set(order.map((e) => e.ruleId));
  for (const e of order) {
    for (const r of credits.filter((x) => x.ruleId === e.ruleId)) {
      const amountCents = creditAt(r, end);
      if (r.claimant === "claiming_person") {
        // Reported at the high end only, for the card that says whose return it goes on.
        if (end === "most" && amountCents > 0)
          forOthers.push({ ruleId: r.ruleId, label: e.label, amountCents });
        continue;
      }
      if (amountCents <= 0) continue;
      items.push({
        ruleId: r.ruleId,
        line: e.line,
        label: e.label,
        amountCents,
        ...splitCredit(r, amountCents),
      });
    }
  }
  const unplaced = [
    ...new Set(credits.filter((r) => !placedIds.has(r.ruleId)).map((r) => r.ruleId)),
  ];
  return { items, forOthers, unplaced: unplaced.sort() };
}

// A credit that takes part of the tax before the child tax credit does (Schedule 3 lines 1 to 4).
export const beforeChildCredit = (i: Pick<CreditItem, "line">): boolean =>
  CREDIT_LINES.indexOf(i.line) < CREDIT_LINES.indexOf(CHILD_CREDIT_LINE);

export type AppliedCredit = Readonly<{
  ruleId: string;
  line: CreditLineId;
  label: string;
  // What the rule said the credit is, what came off the tax (never more than the tax left) and what
  // is paid back whatever the tax.
  amountCents: number;
  nonrefundableUsedCents: number;
  refundableCents: number;
}>;

// Takes the nonrefundable parts off the tax in order, each limited to the tax left.
export function takeFromTax(items: readonly CreditItem[], taxCents: number) {
  let left = Math.max(0, taxCents);
  const applied: AppliedCredit[] = items.map((i) => {
    const used = Math.min(i.nonrefundableCents, left);
    left -= used;
    return {
      ruleId: i.ruleId,
      line: i.line,
      label: i.label,
      amountCents: i.amountCents,
      nonrefundableUsedCents: used,
      refundableCents: i.refundableCents,
    };
  });
  return { applied, leftCents: left };
}

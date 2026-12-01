import {
  CARD_CHECK_MODE,
  type CardCheckMode,
  CHECK_DEDUCTION_TOP_RATE,
  CHECK_RECURRING_MIN_GAP_DAYS,
  CHECK_SAVING_MAX_SHARE_OF_OUTFLOW,
} from "@/config/detection";
import { federalParams, NoTaxParamsError } from "@/config/tax-params";
import { lawYearOf } from "@/planning/student-tax";
import type { ProfileInput } from "@/profile/build";
import type { Suggestion } from "./contract";

// Gate 2 of the findings gates for the suggestion cards: the claim of each card is re-read from the
// person's own data just before the scan keeps it. A card whose claim fails is not shown; the scan
// writes an ops event with the card's id's capability and topic and nothing else. Pure.
//
//  - a worth is a whole, non-negative number of cents;
//  - a card that "saves" money does not promise more than a year of everything the person pays out
//    (their charges, annualised from the days they cover);
//  - a deduction card's worth in tax is at most the deduction at the top federal rate (the student
//    loan interest card: founder case 3, a saving larger than the person's whole tax).
// Cards for a subscription or a recurring charge already read the Subscriptions page's own rows
// (src/detectors/recurring-source.ts), and the rule-engine tax cards are checked by the tax bench.

export type SuggestionCheck = { ok: true } | { ok: false; reason: string };

const DAY = 86_400_000;

// A year of what the person pays out, from their charges: the money out of the days the data
// covers, scaled to 365. Null when the data covers less than a month of days.
export function yearlyOutflowCents(data: ProfileInput): number | null {
  const out = data.transactions.filter((t) => t.amountCents > 0);
  if (out.length === 0) return null;
  const days = out.map((t) => Date.parse(`${t.date}T00:00:00Z`) / DAY);
  const span = Math.max(...days) - Math.min(...days) + 1;
  if (span < CHECK_RECURRING_MIN_GAP_DAYS * 6) return null;
  return Math.round((out.reduce((s, t) => s + t.amountCents, 0) * 365) / span);
}

// Whether a saving is more than the person pays out in the years the check allows. A strategist idea
// (its worth is the sum of its parts') and a stored one are held to this too.
export function savesMoreThanTheyPay(worthCents: number, data: ProfileInput): boolean {
  const outflow = yearlyOutflowCents(data);
  return outflow !== null && worthCents > outflow * CHECK_SAVING_MAX_SHARE_OF_OUTFLOW;
}

export function checkSuggestion(s: Suggestion, data: ProfileInput): SuggestionCheck {
  if (!Number.isInteger(s.worthCents) || s.worthCents < 0) return { ok: false, reason: "worth" };
  if (s.worthKind === "saves" && !s.factOnly && savesMoreThanTheyPay(s.worthCents, data)) {
    return { ok: false, reason: "saves more than the person pays out in a year" };
  }
  if (s.capability === "taxes" && s.topic === "student_loan_interest") {
    try {
      const max = federalParams(lawYearOf(data.today)).studentLoanInterest.value.max;
      if (s.worthCents > Math.ceil(max * CHECK_DEDUCTION_TOP_RATE)) {
        return { ok: false, reason: "a deduction worth more than the deduction at the top rate" };
      }
    } catch (error) {
      if (!(error instanceof NoTaxParamsError)) throw error;
    }
  }
  return { ok: true };
}

export function checkSuggestions(
  data: ProfileInput,
  suggestions: readonly Suggestion[],
  mode: CardCheckMode = CARD_CHECK_MODE,
): { kept: Suggestion[]; dropped: { suggestion: Suggestion; reason: string }[] } {
  const kept: Suggestion[] = [];
  const dropped: { suggestion: Suggestion; reason: string }[] = [];
  for (const s of suggestions) {
    const result = checkSuggestion(s, data);
    // "report" keeps every card and only reports the failure; "hold" drops it (CARD_CHECK_MODE).
    if (result.ok || mode === "report") kept.push(s);
    if (!result.ok) dropped.push({ suggestion: s, reason: result.reason });
  }
  return { kept, dropped };
}

// The ops event's code for a dropped card: its capability and topic, as SHOUTING_SNAKE.
export const checkCodeOf = (s: Pick<Suggestion, "capability" | "topic">): string =>
  `${s.capability}_${s.topic}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");

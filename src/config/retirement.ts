import { federalParams, ownLawYear } from "@/config/tax-params";

// The retirement planner (spec step 132): contribution limits, the target and the rules
// of thumb behind it, each with its source. Projections use the returns and inflation in
// src/config/market-assumptions.ts and are always shown as a range.

// A year's limits (the tax-params table, Tax T32c): what a person may put into a 401(k), 403(b) or
// 457(b) plan from their pay, the extra from 50 (catch-up) and the larger extra at 60 to 63, and
// IRA limits. They are indexed every year, so a reader asks for the year its own figure is for (the
// calendar year of the pay or the contribution). A year without figures throws NoTaxParamsError and
// the card is held back or shows W-N, never another year's number.
export const CATCH_UP_AGE = 50;
export const SUPER_CATCH_UP_AGES = [60, 63] as const;

// The notice each year's limits were read from (the figures themselves are in tax-params).
const LIMITS_NOTICE: Readonly<Record<number, string>> = {
  2025: "IRS Notice 2024-80",
  2026: "IRS Notice 2025-67",
  2027: "IRS Notice 2026-66",
};

export function retirementLimits(year: number) {
  const l = federalParams(ownLawYear(year)).contributionLimits.value;
  return {
    year,
    employeeDeferralCents: l.workplace,
    catchUpCents: l.workplaceCatchUp50,
    superCatchUpCents: l.workplaceCatchUp60to63,
    iraCents: l.ira,
    iraCatchUpCents: l.iraCatchUp50,
    source: `${LIMITS_NOTICE[year] ?? "IRS"} (${year} limits)`,
  };
}

// When the projection stops: the full Social Security retirement age for anyone born in
// 1960 or later (Social Security Administration).
export const RETIREMENT_AGE = 67;
// When the person hasn't said their age, the retirement planner can still answer from their
// accounts with an age that stands for their stage of life (Jane's profile works the stage out
// from their data). Each is the middle of its stage. FOR REVIEW. Shown as a guess, with a
// request for their age and goals to sharpen it.
export const STAGE_AGES: Readonly<Record<string, number>> = {
  starting: 27,
  raising: 38,
  peak: 46,
  approaching: 58,
};
export const RETIREMENT_AGE_SOURCE =
  "Social Security's full retirement age for people born in 1960 or later";

// The target: about ten times your yearly pay saved by 67 (Fidelity's savings guideline),
// in today's dollars.
export const TARGET_TIMES_PAY = 10;
export const TARGET_SOURCE = "Fidelity's guideline: about 10 times your pay saved by 67";

// What a nest egg could pay out each year: 4% of it, the usual starting rate from studies
// of past markets (Bengen, 1994; the Trinity study, 1998). A rule of thumb, not a promise.
export const WITHDRAWAL_RATE = 0.04;
export const WITHDRAWAL_SOURCE = "The 4% rule of thumb (Bengen 1994; Trinity study 1998)";

// Roth or traditional, by yearly pay, for a single filer: below the first line the person
// is likely in the 10% or 12% federal bracket, where paying the tax now (Roth) usually
// wins; above the second, in the 32% bracket or higher, where the deduction now
// (traditional) usually wins; in between, a mix. Pay before deductions, so the lines sit
// above the bracket edges by about the standard deduction. To be replaced by the taxes
// lane's brackets and the person's filing status (src/config/tax-rates.ts) when it lands.
export const ROTH_BELOW_PAY_CENTS = 6_500_000;
export const TRADITIONAL_ABOVE_PAY_CENTS = 21_500_000;
// Source: Federal brackets for a single filer: 12% and below favours Roth, 32% and above traditional

// Contributions from the employer, by the investment transaction's name (Plaid gives one
// "contribution" subtype for both).
export const EMPLOYER_CONTRIBUTION = /\b(?:match|employer|company|profit sharing|safe harbor)\b/i;

// The 60-day rollover clock (connectors roadmap round 17; IRS "Rollovers of retirement plan and IRA
// distributions"): a payout from a plan or IRA can still be rolled over if it goes into an IRA or
// plan within 60 days of being received. A plan withholds 20% from a payout it could have rolled
// over directly. A bank deposit counts as one when its words name a plan or IRA and a payout, and
// it's at least minCents. FOR REVIEW.
export const ROLLOVER_CLOCK = {
  days: 60,
  planWithholdingShare: 0.2,
  minCents: 100_000,
  urgentDays: 14,
  plan: /\b(?:401\s?\(?k\)?|403\s?\(?b\)?|457|ira|pension|retirement plan|tsp)\b/i,
  payout: /\b(?:dist(?:ribution)?|distr|withdrawal|payout|rollover)\b/i,
  source:
    "https://www.irs.gov/retirement-plans/plan-participant-employee/rollovers-of-retirement-plan-and-ira-distributions",
} as const;

// Suggesting more each year: never more than this share of pay at once.
export const MAX_SUGGESTED_RAISE = 0.1;

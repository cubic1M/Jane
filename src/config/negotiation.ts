// The practice negotiation's limits and thresholds (src/lib/practice/). Rates and numbers live here,
// never inline. Money is whole cents.

// How many times the vendor is written to (offers and refusals read) before Jane hands the case to
// the owner with what was tried.
export const MAX_ROUNDS = 5;

// What an owner may set before a case starts.
export const LIMITS = {
  // The highest monthly price a limit can be (a business phone or internet bill).
  maxMonthlyCents: 1_000_000,
  // A target under this share of the bill's monthly price is not believable.
  minTargetPercent: 10,
};

// How many practice cases an owner may have alive at once (each one is a person and a bill copy).
export const PRACTICE_MAX_LIVE_PER_OWNER = 5;

// A start, and a play action, per person per window (src/config/rate-limits.ts holds the table).
export const PRACTICE_START_LIMIT = { limit: 10, windowSeconds: 60 * 60 };
export const PRACTICE_PLAY_LIMIT = { limit: 200, windowSeconds: 60 * 60 };

// How long the practice vendor takes to answer an email, in hours (a call is answered at once). The
// exact hour is worked out from the case, so a run replays the same.
export const DESK_REPLY_HOURS = { min: 18, spread: 8 };

// How long after an accepted offer the vendor issues the next bill, in days.
export const NEXT_BILL_AFTER_DAYS = 30;

// A text call's first line. Jane says what it is before anything else.
export const CALL_DISCLOSURE =
  "an AI calling on behalf of the business, with the owner's permission";

// The desk will not give more than this off a month, in total (one desk's own rule, but also the
// most a practice vendor ever gives).
export const DESK_MAX_OFF_CENTS = 3000;

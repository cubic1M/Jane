// The Jane Cash waitlist's words (spec step 298), in one place: the join button, the note beside
// it, the line once someone is on the list, and the line for a join that didn't go through. Jane
// Cash doesn't exist yet, so none of them gives a rate, a figure, a date or an outcome, or says
// earn, interest, bank, insured, FDIC, savings account or "move your cash"
// (src/config/jane-cash.test.ts).
// - "can't promise", never "promises no": the guardrails read "promises no rate" as a promised
//   outcome;
// - "isn't open yet", never "isn't available yet": the end-to-end crawl reads "isn't available" on
//   a page as a dead end (e2e/crawl.ts).
// Outside the chat only (founders, 2026-12-18): the chat says and offers nothing of it.

export const JANE_CASH_JOIN_LABEL = "Join the Jane Cash waitlist";

export const JANE_CASH_NOTE =
  "Jane Cash isn't open yet. Joining is free and doesn't move any money.";

export const JANE_CASH_JOINED = "You're on the Jane Cash waitlist.";

// A join that didn't go through, when the server can't be reached or doesn't say why: the house's
// line, as the plan item and the comparison cards say it.
export const JANE_CASH_JOIN_FAILED = "That didn't go through. Try again.";

// Where a join came from: the idle-cash card (/report/[findingId]), its plan item, or the box on
// /report. It goes with the join's audit row and analytics event, never in the table, which holds
// who and when.
export const JANE_CASH_FROM = ["card", "plan", "report"] as const;
export type JaneCashFrom = (typeof JANE_CASH_FROM)[number];

export const isJaneCashFrom = (value: unknown): value is JaneCashFrom =>
  (JANE_CASH_FROM as readonly unknown[]).includes(value);

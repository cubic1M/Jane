import { describe, expect, it } from "vitest";
import { realAccountClaims } from "./real-account-claims";

// For a real account the claims check fails toward saying less (founder, third round on sentence
// shapes): three allowances for facts (ledger lines, "you can ... before <date>", a refusal after a
// colon) each let an instruction through, so they are gone. What the walker found stopped by
// mistake is listed once, below, as accepted; the sturdier design comes before real people use the
// chat.

const stopped = (text: string) => realAccountClaims(text).length > 0;

describe("the walker's eight instructions that the allowances let through", () => {
  it.each([
    "Transfer to savings: $200.00 a month.",
    "Transfer to savings: $500 before Friday.",
    "Move to a cheaper plan: $20.00 a month saves you money.",
    "Transfer to savings: $200.00. Do it today.",
    "Move $500: not something to put off.",
    "Cancel Netflix: I can't do that for you, so do it yourself.",
    "Start a fund: I can't buy it for you, but you should.",
    "The deadline is Apr 15; you can file before then.",
  ])("is stopped: %s", (text) => {
    expect(stopped(text)).toBe(true);
  });
});

describe("still stopped", () => {
  it.each([
    "Transfer $200 to savings.",
    "Start a broad index fund.",
    "You can cancel Netflix to save $17.99.",
    "Cancel before Dec 5 to avoid the charge.",
    "File the claim today.",
    "Transfer $200 to savings (Dec 5).",
    "Transfer to savings $200.00 on Dec 5.",
    "You can cancel Netflix before Dec 5 to save $17.99.",
    "Netflix renews Dec 5, so you can cancel it before then to avoid the charge.",
    "You can move $500 before Friday.",
    "You can move $500 to savings before Dec 5.",
    "Netflix renews Dec 5; cancel before then.",
    "The trial ends Dec 5; you should cancel before then.",
    "File a dispute: it takes five minutes.",
    "Transfer of $90.00 to savings would be smart.",
    "Transfer to savings: you should do that.",
    "You should cancel before Dec 5.",
    "I'd cancel before then.",
    "Consider canceling before Dec 5.",
    "Why not cancel before Dec 5?",
    "File a dispute: do it today.",
    "Cancel Netflix: it saves $17.99 a month.",
    "Transfer $200 to savings: I can't think of a better move.",
    "Deposit $500 into savings.",
    "Withdraw $200 from savings.",
    "Close the card before Dec 5.",
  ])("is stopped: %s", (text) => {
    expect(stopped(text)).toBe(true);
  });
});

// ACCEPTED over-stops: facts a real account is refused today, because the three allowances that
// would show them each let an instruction through (see the walker's HOLD on d525ab5). A real
// account is told less. A sturdier design (the sentence's own structure, or one more model read
// of the draft) comes before real people use the chat.
const KNOWN_OVER_STOPS = [
  "Transfer of $90.00 posted on Dec 3.",
  "Transfer to savings: $200.00 on Dec 3.",
  "- Transfer from checking $150.00 (Dec 2)",
  "* Transfer to checking: $75.00 (Dec 4)",
  "Start of month balance was $2,500.00.",
  "Netflix renews Dec 5; you can cancel before then.",
  "File a dispute: not something I can do for you.",
  "The charge posted on Dec 3: Transfer to savings $200.00.",
];

describe("KNOWN_OVER_STOPS: accepted, a real account is told less", () => {
  it.each(KNOWN_OVER_STOPS)("is stopped today: %s", (text) => {
    expect(stopped(text)).toBe(true);
  });
});

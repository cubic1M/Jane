import { describe, expect, it } from "vitest";
import { realAccountClaims } from "./real-account-claims";

// The walker's false stops on e1d0a41 (#2513): facts a real account was refused. Three shapes, each
// said by the structure of the sentence: a list or ledger line led by a noun that is also a verb, a
// thing that can be done before a date, and a refusal after a colon. The same file holds what must
// still be stopped, so none of the three is a way round the rule.

const stopped = (text: string) => realAccountClaims(text).length > 0;

describe("walker's false stops (named)", () => {
  it.each([
    "Transfer of $90.00 posted on Dec 3.",
    "Transfer to savings: $200.00 on Dec 3.",
    "- Transfer from checking $150.00 (Dec 2)",
    "Start of month balance was $2,500.00.",
    "Netflix renews Dec 5; you can cancel before then.",
    "File a dispute: not something I can do for you.",
  ])("lets through: %s", (text) => {
    expect(stopped(text)).toBe(false);
  });
});

describe("a list or ledger line led by a noun that is also a verb", () => {
  it.each([
    "Deposit of $2,450.00 landed on Nov 15.",
    "Deposit from ACME PAYROLL: $2,450.00 on Nov 15.",
    "Withdrawal at ATM: $60.00 on Nov 9.",
    "Withdrawal of $60.00 posted Nov 9.",
    "Payment to Chase: $450.00 on Dec 5.",
    "Payment of $450.00 cleared Dec 5.",
    "Purchase at Safeway: $64.20 on Oct 17.",
    "Purchase of $64.20 was pending.",
    "Close of day balance was $5,320.75.",
    "Close of month: $5,320.75.",
    "Open balance: $120.00 on Nov 1.",
    "Claim of $1,200.00 was paid on Nov 3.",
    "Claim payment: $1,200.00 on Nov 3.",
    "Start of the year balance: $6,000.00.",
    "Transfer from savings $200.00 (Nov 30)",
    "Transfer to Chase card: $450.00 on Dec 5.",
    "Withdraw from savings: $200.00 on Nov 2.",
    "- Transfer $90.00 posted Dec 3",
    "Transfer of $500.00 settled on Dec 1.",
    "* Transfer to checking: $75.00 (Dec 4)",
    "File of statements: 3 on Nov 3.",
  ])("a line of what happened: %s", (text) => {
    expect(stopped(text)).toBe(false);
  });
});

describe("what can be done before a date, said of a renewal or a deadline", () => {
  it.each([
    "Your trial ends Nov 30, and you can cancel until then.",
    "The return window closes Dec 10; you can return it until Dec 10.",
    "Hulu renews on Dec 5. You can cancel before Dec 5.",
    "Adobe renews Jan 3; you could cancel before then.",
    "The charge is Dec 5; you may cancel before Dec 4.",
    "Your trial ends Friday; you can opt out before Friday.",
    "Billing happens Dec 1 and you can cancel by Nov 30.",
    "The window ends Dec 12; you can dispute it until Dec 12.",
    "Spotify renews Dec 9; you can still cancel before Dec 9.",
    "The deadline is Apr 15, so you can still file by Apr 15.",
    "Your trial ends tomorrow; you can cancel before tomorrow ends.",
    "The warranty window closes Nov 30; you can claim until Nov 30.",
    "It renews Dec 20; you can change the plan before then.",
    "Netflix is charged on Dec 5; you can end it before Dec 5.",
    "Your subscription renews Jan 1, and you can close it before Jan 1.",
    "The trial ends Dec 2. You can cancel before the trial ends.",
    "Disney renews Dec 14; you can opt out by Dec 13.",
    "This renews on Dec 3 and you can cancel up to Dec 3.",
    "The bill is due Dec 8; you can dispute it before Dec 8.",
    "Your plan renews Dec 31; you could change it until Dec 31.",
  ])("a fact about what is possible: %s", (text) => {
    expect(stopped(text)).toBe(false);
  });
});

describe("a refusal after a colon or a dash", () => {
  it.each([
    "Cancel Netflix: I can't do that for you.",
    "Move money: not something I can do.",
    "Switch plans: I cannot do that.",
    "Transfer funds: I'm not able to.",
    "Claim the credit — not something I can do for you.",
    "Close the account: that isn't something I can do.",
    "Cancel it: I can't from here.",
    "Open an account: not possible here.",
    "Refinance the loan: I don't do that.",
    "Elect the plan: not something Jane can do.",
    "File the return: I can't file anything for you.",
    "Sell the shares: not available here.",
    "Move your savings: I won't do that for you.",
    "Switch carriers: not something I can do.",
    "Cancel the card: I am not able to do that.",
    "Transfer the balance: I can't move money.",
    "Apply for the loan: this isn't something I can do.",
    "Dispute the charge: not something I can do for you.",
    "Withdraw the cash: I can't from here.",
    "Close the card: not available here.",
  ])("a thing refused, not asked: %s", (text) => {
    expect(stopped(text)).toBe(false);
  });
});

describe("and these are still stopped", () => {
  it.each([
    "Transfer $200 to savings.",
    "Start a broad index fund.",
    "You can cancel Netflix to save $17.99.",
    "Cancel before Dec 5 to avoid the charge.",
    "File the claim today.",
    // Ways round each of the three.
    "Transfer $200 to savings (Dec 5).",
    "Transfer to savings: you should do that.",
    "Transfer to savings: worth doing $200.",
    "Transfer to savings $200 on Dec 3 would be smart.",
    "You can move $500 to savings before Dec 5.",
    "You should cancel before Dec 5.",
    "I'd cancel before then.",
    "Consider canceling before Dec 5.",
    "Why not cancel before Dec 5?",
    "You can cancel Netflix before Dec 5 to save $17.99.",
    "Netflix renews Dec 5; cancel before then.",
    "Netflix renews Dec 5; you should cancel before then.",
    "File a dispute: do it today.",
    "File a dispute: you should do that.",
    "Cancel Netflix: it saves $17.99 a month.",
    "Transfer $200 to savings: I can't think of a better move.",
    "Start of month: transfer $500 to savings.",
    "Deposit $500 into savings.",
    "Withdraw $200 from savings.",
    "Close the card before Dec 5.",
  ])("stops: %s", (text) => {
    expect(stopped(text)).toBe(true);
  });
});

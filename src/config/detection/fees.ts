import type { PfcDetailed } from "@/categorize/taxonomy";

// --- Bank fees and card interest ---------------------------------------------------

// Fees a bank or card issuer charged. Interest is its own finding (card interest).
// A credit counts against a fee only on the same account, dated on or after the fee, and within this
// many days of it (messy-bank QA: an overdraft fee reversed two days later still counted; walker 12-01:
// a February credit, or one on another card, cancelled an unpaid November fee). Why 45: a bank gives a
// fee back the day the person calls or on the next statement, and a statement cycle is up to 31 days
// with the fee anywhere in it, so a courtesy credit lands within a cycle plus the days it takes to
// post. Past that it is a different event (a dispute taking two cycles is the exception this leaves out).
export const FEE_REVERSAL_DAYS = 45;
// Money in is a fee given back when, on the same account inside the window, it is (a) filed under a
// bank-fee category (Jane's own rule files every "FEE REFUND" / "FEE REVERSAL" under other bank fees; a
// linked bank files a reversal by no category of its own: Plaid's category list, plaid.com/documents/
// transactions-personal-finance-category-taxonomy.csv read 2026-12-01, has none for a fee given back) or
// (b) its words say a fee was given back, UNLESS it is clearly about something that is not a bank or card
// fee (NOT_A_BANK_FEE). Then the KIND says which fee it goes to (FEE_WORD_KINDS).
// (b): a fee (or a named kind of charge) and a word for giving it back, in either order.
const FEE_WORD =
  "fees?|(?:service|finance|interest|maintenance|late|overdraft|nsf|returned item) charges?";
const GIVEN_BACK =
  "refund(?:ed)?|revers(?:al|ed)|credit(?:ed)?|rebate|waived|waiver|adjust(?:ment|ed)|courtesy";
export const FEE_REFUND_WORDS = new RegExp(
  `\\b(?:${FEE_WORD})\\b.*\\b(?:${GIVEN_BACK})\\b|\\b(?:${GIVEN_BACK})\\b.*\\b(?:${FEE_WORD})\\b`,
  "i",
);
// Clearly not a bank or card fee, whatever it is filed under (walker 12-01: "TUITION FEE REFUND" removed a
// late-fee card): a school's, a merchant's, a booking's, a gym's or club's, and a membership that is not a
// card's annual membership fee. A payment processor's fees are PROCESSOR_FEE_PAYEE.
export const NOT_A_BANK_FEE =
  /\b(?:tuition|school|university|college|registration|application|enrol+ment|booking|ticket|delivery|gym|fitness|club|stripe|square|paypal)\b|\bmembership\b(?!\s+fees?)|(?<!annual\s)\bmembership\s+fees?\b/i;
// The name of a bank or card issuer: "UNIVERSITY CREDIT UNION", "STANFORD FCU". Its words do not make a fee
// refund something else (a credit union named for a school still gives overdraft fees back).
export const ISSUER_NAME =
  /\b(?:(?!(?:fees?|refunds?|refunded|reversal|reversed|credited|rebate|waived|adjustment|tuition)\b)\w+\s+){0,3}(?:credit union|bank|fcu|savings and loan)\b/gi;
// The kind of fee a line is, by its words: a credit goes to a fee of its own kind first, and a hard kind
// (late, overdraft, NSF, ATM, foreign, cash advance, interest) never to another. Interest and finance
// charges are no bank fee, so a credit for one cancels none. Soft kinds (service, annual, paper statement)
// are only a preference.
export const FEE_WORD_KINDS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:interest|finance[\s-]+charges?)\b/i, "BANK_FEES_INTEREST_CHARGE"],
  [/\blate\b/i, "BANK_FEES_LATE_FEES"],
  [/\b(?:overdraft|od fee)/i, "BANK_FEES_OVERDRAFT_FEES"],
  [/\b(?:nsf|insufficient|returned item)\b/i, "BANK_FEES_INSUFFICIENT_FUNDS"],
  [/\batm\b/i, "BANK_FEES_ATM_FEES"],
  [/\bforeign\b/i, "BANK_FEES_FOREIGN_TRANSACTION_FEES"],
  [/\bcash advance\b/i, "BANK_FEES_CASH_ADVANCE"],
  [/\b(?:maintenance|service)\b/i, "service"],
  [/\bannual\b/i, "annual"],
  [/\bstatement\b/i, "paper statement"],
];
export const BANK_FEE_CATEGORIES: readonly PfcDetailed[] = [
  "BANK_FEES_ATM_FEES",
  "BANK_FEES_CASH_ADVANCE",
  "BANK_FEES_FOREIGN_TRANSACTION_FEES",
  "BANK_FEES_INSUFFICIENT_FUNDS",
  "BANK_FEES_LATE_FEES",
  "BANK_FEES_OTHER_BANK_FEES",
  "BANK_FEES_OVERDRAFT_FEES",
];

// Interest on purchases. PFCv2 files cash-advance interest under BANK_FEES_CASH_ADVANCE,
// which the bank fees finding already counts.
export const CARD_INTEREST_CATEGORIES: readonly PfcDetailed[] = ["BANK_FEES_INTEREST_CHARGE"];

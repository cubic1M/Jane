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
// How a bank words money given back for a fee ("LATE FEE REVERSAL", "FEE REFUND", "REVERSAL OF LATE FEE",
// "FEE REBATE", "OVERDRAFT FEE WAIVED"): the one pattern (named bank-fee kinds, see below), so a refund reads the same wherever it is read
// (src/planning/fee-credits.ts, the refund check). Jane's own category rule files such a money-in line
// under other bank fees (src/categorize/rule-lists/1-bank-loans-income.ts); a linked bank's category for
// it is not set: Plaid's category list (plaid.com/documents/transactions-personal-finance-category-
// taxonomy.csv, read 2026-12-01) has no category for a fee given back, only BANK_FEES_* for the fees.
// A credit is about a BANK or CARD fee being given back only when its words name one of these kinds of
// fee (never "fee" and "refund" near each other in a line about something else: a school's, a merchant's
// or a gym's fee; walker 12-01, "TUITION FEE REFUND" removed a late-fee card), or say a bare "fee" given
// back at the start of the line ("FEE REVERSAL", "REVERSAL OF FEE").
const BANK_FEE_KINDS = [
  "late (?:payment )?fees?",
  "overdraft(?: fees?)?",
  "od fees?",
  "nsf(?: fees?)?",
  "insufficient funds(?: fees?)?",
  "returned item(?: fees?)?",
  "(?:monthly|account) (?:maintenance |service )?(?:fees?|charges?)",
  "maintenance fees?",
  "service charges?",
  "atm (?:fees?|surcharges?)",
  "annual card fees?",
  "foreign (?:transaction|exchange) fees?",
  "cash advance fees?",
  "finance charges?",
  "interest charges?",
].join("|");
const FEE_GIVEN_BACK =
  "refund(?:ed)?|reversal|reversed|credit(?:ed)?|rebate|waived|waiver|adjustment";
export const FEE_REFUND_WORDS = new RegExp(
  `\\b(?:${BANK_FEE_KINDS})\\b.*\\b(?:${FEE_GIVEN_BACK}|courtesy)\\b|\\b(?:${FEE_GIVEN_BACK}|courtesy)\\b.*\\b(?:${BANK_FEE_KINDS})\\b|^\\W*(?:fees?\\s+(?:${FEE_GIVEN_BACK})|(?:${FEE_GIVEN_BACK})\\s+(?:of\\s+)?fees?)(?:\\s+[\\d/#*.-]+)*\\W*$`,
  "i",
);
// The fee kind a credit's words name, for a credit a bank files under other bank fees ("LATE FEE REVERSAL"):
// it is set against a fee of that kind first, and a late, overdraft, NSF, ATM, foreign or cash-advance
// credit only against that kind. Service, maintenance and annual wording is other bank fees (a preference).
export const FEE_WORD_KINDS: readonly (readonly [RegExp, PfcDetailed])[] = [
  [/\blate\b/i, "BANK_FEES_LATE_FEES"],
  [/\b(?:overdraft|od fee)/i, "BANK_FEES_OVERDRAFT_FEES"],
  [/\b(?:nsf|insufficient|returned item)\b/i, "BANK_FEES_INSUFFICIENT_FUNDS"],
  [/\batm\b/i, "BANK_FEES_ATM_FEES"],
  [/\bforeign\b/i, "BANK_FEES_FOREIGN_TRANSACTION_FEES"],
  [/\bcash advance\b/i, "BANK_FEES_CASH_ADVANCE"],
  [/\b(?:maintenance|service|annual)\b/i, "BANK_FEES_OTHER_BANK_FEES"],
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

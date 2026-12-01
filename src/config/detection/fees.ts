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
// "FEE REBATE", "OVERDRAFT FEE WAIVED"): the one pattern, so a refund reads the same wherever it is read
// (src/planning/fee-credits.ts, the refund check). Jane's own category rule files such a money-in line
// under other bank fees (src/categorize/rule-lists/1-bank-loans-income.ts); a linked bank's category for
// it is not set: Plaid's category list (plaid.com/documents/transactions-personal-finance-category-
// taxonomy.csv, read 2026-12-01) has no category for a fee given back, only BANK_FEES_* for the fees.
export const FEE_REFUND_WORDS =
  /\b(fee|overdraft|od)\b.*\b(refund|reversal|reversed|credit|rebate|waived|adjustment)\b|\b(refund|reversal|courtesy credit|rebate|waiver)\b.*\bfee\b/i;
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

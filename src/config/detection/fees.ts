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
// A credit that names the kind of fee it gives back ("LATE FEE REFUND") may be larger than the fees of that
// kind in the data (the rest was a fee from before the data starts), but no more than this many times the
// largest of them. Why 3: a bank gives a few fees back in one line (a customer call, a goodwill reversal of
// a month's fees); a line many times the biggest fee is a settlement or income whose words happen to say
// "fee" ($2,500 against $39 late fees). Money in that names no kind must fit the fees instead.
export const FEE_REFUND_MAX_MULTIPLE = 3;
// Money in is a fee given back when, on the same account inside the window, it is (a) filed under a
// bank-fee category (Jane's own rule files every "FEE REFUND" / "FEE REVERSAL" under other bank fees; a
// linked bank files a reversal by no category of its own: Plaid's category list, plaid.com/documents/
// transactions-personal-finance-category-taxonomy.csv read 2026-12-01, has none for a fee given back) or
// (b) its words say a BANK fee was given back, and then (c) what it gives back FITS (its amount is at most
// the fee it is set against, or at most the open fees of that kind when one line gives several back:
// src/planning/fee-credits.ts) and (d) what it says it refunds is not something else (SUBJECT below).
// The words, (b): a word for giving back (GIVEN_BACK_*) and a fee or charge (FEE_NOUN) that is a bank's: a
// BANK_FEE_KIND_WORD right in front of the noun (or one filler word before it) ("overdraft fee", "monthly service fee", "ATM fee"),
// or the noun alone ("FEE REVERSAL", "REVERSAL OF FEE": nothing before it that names another thing, and
// only a strong word). "credit" and "adjustment" are weak: they count only beside a bank-fee kind, never
// in a deposit's own text (INCOME_CREDIT_PHRASES) or after a noun that is not a bank-fee kind ("CONSULTING
// FEE ADJUSTMENT", "SPEAKING FEE", "DIRECTOR FEES": money earned, not a refund). Words are matched as
// whole tokens, so "creditor" or "feeling" is never a hit.
export const FEE_NOUNS: ReadonlySet<string> = new Set(["fee", "fees", "charge", "charges"]);
export const GIVEN_BACK_STRONG: ReadonlySet<string> = new Set([
  "refund",
  "refunded",
  "reversal",
  "reversed",
  "reverse",
  "rebate",
  "waived",
  "waiver",
  "courtesy",
]);
export const GIVEN_BACK_WEAK: ReadonlySet<string> = new Set([
  "credit",
  "credited",
  "adjust",
  "adjusted",
  "adjustment",
  "adj",
]);
// What makes a "fee" a bank's: the kind of fee, or the account or card it is on.
export const BANK_FEE_KIND_WORDS: ReadonlySet<string> = new Set([
  "late",
  "overdraft",
  "od",
  "nsf",
  "insufficient",
  "returned",
  "item",
  "atm",
  "foreign",
  "transaction",
  "cash",
  "advance",
  "maintenance",
  "service",
  "monthly",
  "annual",
  "membership",
  "statement",
  "paper",
  "bank",
  "courtesy",
  "account",
  "checking",
  "banking",
  "savings",
  "card",
  "wire",
  "stop",
  "protection",
  "inactivity",
  "dormant",
  "minimum",
  "balance",
  "excess",
  "withdrawal",
  "transfer",
  "replacement",
  "research",
  "copy",
  "cashier",
  "cashiers",
  // "RETURNED CHECK FEE", "CASHIERS CHECK FEE": the check sits between the kind and the noun.
  "check",
  "checks",
  "money",
  "extended",
  "sustained",
  "negative",
]);
// A line a bank filed under OTHER bank fees (Jane's own rule files every money-in "FEE REFUND" there, and a
// linked bank may file anything fee-like) still counts as a fee given back unless its fee noun belongs to
// something else: "SHIPPING FEE REFUND", "DOCTOR VISIT FEE REFUND", "ACH CREDIT ... CONSULTING FEE". Its
// fee noun is then preceded by a word that is no bank-fee kind (see namesOtherFee in fee-credits.ts); a
// hard bank-fee category (late, overdraft, ATM...) is not asked at all.
// A deposit's own words, which are never a refund: "ACH CREDIT", "WIRE CREDIT", "MOBILE DEPOSIT CREDIT".
export const INCOME_CREDIT_PHRASES =
  /\b(?:ach|wire|mobile|remote|direct|check)\s+(?:deposit\s+)?(?:credit|deposit)\b|\bdeposit\s+credit\b|\bcredit\s+(?:from|memo)\b/gi;
// SUBJECT: what a line says it refunds. The words in front of the fee noun (up to SUBJECT_WINDOW of them,
// stopping at a word that names an account, street, branch or card, which is where the bank's own name
// begins: "COLLEGE CHECKING MONTHLY FEE REFUND", "UNIVERSITY AVE ATM FEE REBATE", "UNITED CLUB CARD ANNUAL
// FEE REFUND"), and the word after "for" ("FEE REFUND FOR TUITION"). A word here from NOT_A_BANK_SUBJECT
// says the refund is of a school's, a shop's, a booking's, a gym's or a club's fee; it can then cancel only
// a fee whose own text carries the same word (a "MEMBERSHIP FEE CREDIT" cancels an "ANNUAL MEMBERSHIP FEE"
// and not a late fee). Words after the noun that are no "for" (a ticket number, a street, "DELIVERY OF
// STATEMENT") are never the subject; a hard bank-fee category on the credit is not overridden by them.
// "membership" after "annual" is the card's own annual membership fee.
export const SUBJECT_WINDOW = 3;
// A word that may sit between a bank-fee kind and the fee noun ("LATE PAYMENT FEE"); any other noun there ends the kind.
export const FEE_FILLER_WORDS: ReadonlySet<string> = new Set(["payment", "funds"]);
// A word in front of the noun that carries no meaning of its own ("REVERSAL OF FEE").
export const FEE_CONNECTORS: ReadonlySet<string> = new Set([
  "of",
  "for",
  "the",
  "a",
  "your",
  "any",
]);
// PAYEE: a refund that opens with a name before its fee words ("DOORDASH SERVICE FEE REFUND", "COMCAST LATE
// FEE CREDIT") is that payee's refund, not the bank's: the bank never names a third party on the line for its
// own fee. Every word in front of the fee noun (up to SUBJECT_WINDOW, stopping at an account, street, branch or
// card word) that is none of the bank's own fee words (BANK_FEE_KIND_WORDS, FEE_PREFIX_BANK_WORDS), a word for
// giving back, a connector or a number is such a name, and the credit can cancel only a fee whose own text
// carries it too. Words a bank puts in front of a fee that name no kind of fee by themselves:
// PAYEE, the evidence: a refund is a third party's only on positive evidence, never because a word is not on a
// list of banks (no such list is ever complete: WF, PNC, a credit union, "SAPPHIRE RESERVE", "CUSTOMER SERVICE" are
// the bank's). The evidence is one of: the words in front are a shop or service Jane's own category rules know
// (src/planning/fee-credits.ts, knownShop); the line's own category is one of these primaries (a shop's, not a bank
// fee, a transfer, income or a loan); or a NOT_A_BANK_SUBJECT word (a school, gym, ticket).
export const MERCHANT_PRIMARIES: readonly string[] = [
  "FOOD_AND_DRINK",
  "TRANSPORTATION",
  "TRAVEL",
  "ENTERTAINMENT",
  "GENERAL_MERCHANDISE",
  "RENT_AND_UTILITIES",
  "PERSONAL_CARE",
  "HOME_IMPROVEMENT",
  "MEDICAL",
];
// Kinds of fee only a bank or a card company charges: a card's annual fee and a paper statement fee. No shop has
// one, so the payee question is never asked of a credit of these kinds ("DELTA SKYMILES ANNUAL FEE REFUND" is the
// card's, though Delta is a name Jane knows), and such a credit cancels only a fee of its own kind or of no kind.
export const BANK_ONLY_KINDS: readonly string[] = ["annual", "paper statement"];
export const FEE_PREFIX_BANK_WORDS: ReadonlySet<string> = new Set([
  "debit",
  "deposit",
  "teller",
  "expedited",
  "rush",
  "printed",
  "non",
  "out",
  "network",
]);
export const NOT_A_BANK_SUBJECT: ReadonlySet<string> = new Set([
  "tuition",
  "school",
  "schools",
  "university",
  "college",
  "registration",
  "application",
  "enrollment",
  "enrolment",
  "booking",
  "ticket",
  "tickets",
  "delivery",
  "gym",
  "fitness",
  "club",
  "dues",
  "lunch",
  "stripe",
  "square",
  "paypal",
  "membership",
]);
// Words that begin an account's or card's own reference ("FOR ACCT ABC123", "FOR CARD ENDING 4410"): what
// follows them is an identifier, never what was refunded.
export const ACCOUNT_MARKER_WORDS: ReadonlySet<string> = new Set([
  "acct",
  "account",
  "accounts",
  "card",
  "cards",
  "ref",
  "no",
  "checking",
  "savings",
]);
export const SUBJECT_STOP_WORDS: ReadonlySet<string> = new Set([
  "checking",
  "savings",
  "account",
  "accounts",
  "acct",
  "card",
  "cards",
  "st",
  "street",
  "ave",
  "avenue",
  "blvd",
  "rd",
  "road",
  "branch",
  "union",
  "fcu",
  "bank",
  "ref",
  "no",
]);
// The kind of fee a line is, by its words: a credit goes to a fee of its own kind first, and a hard kind
// (late, overdraft, NSF, ATM, foreign, cash advance, interest) never to another. Interest and finance
// charges are no bank fee, so a credit for one cancels none ("INTEREST CHECKING" is an account, not a
// charge). Soft kinds (service, annual, paper statement) are only a preference.
export const FEE_WORD_KINDS: readonly (readonly [RegExp, string])[] = [
  [
    /\b(?:interest\b(?!\s+(?:checking|savings|bearing|rewards?|account))|finance[\s-]+charges?)/i,
    "BANK_FEES_INTEREST_CHARGE",
  ],
  [/\blate\b/i, "BANK_FEES_LATE_FEES"],
  [/\b(?:overdraft|od fee)/i, "BANK_FEES_OVERDRAFT_FEES"],
  [/\b(?:nsf|insufficient|returned (?:item|check)s?)\b/i, "BANK_FEES_INSUFFICIENT_FUNDS"],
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

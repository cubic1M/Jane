// The bill check (src/lib/bills, spec: the shared notes' bill-check/design.md). A business gives
// Jane one phone or internet bill; Claude copies it into rows, plain code checks the copy, and pure
// functions derive findings. Everything a rule needs to decide lives here, never inline.

// What a bill is doing. `needs_review` means Jane read it but could not check the reading, so it
// makes no findings from it.
export const BILL_STATUSES = ["uploaded", "reading", "read", "needs_review", "failed"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

// How far a bill's text could be checked against the file: a PDF with a text layer, a PDF without
// (a scan, or one the parser could not open), or a picture.
export const CHECK_LEVELS = ["text_checked", "scan", "image"] as const;
export type CheckLevel = (typeof CHECK_LEVELS)[number];

// How far a quote was found in the PDF's text: on the same row as its amount, or only on the same
// page (a text layer often breaks a line into separate runs), or not at all ("missing": the line is
// not in the file). Null where it cannot be checked (a scan or a picture).
export const QUOTE_LEVELS = ["row", "page", "missing"] as const;
export type QuoteLevel = (typeof QUOTE_LEVELS)[number];

// What a charge line is, set by code (never by the reader).
export const CHARGE_CLASSES = [
  "recurring",
  "one_time",
  "usage",
  "equipment",
  "company_fee",
  // A charge under a heading that says "fees" or "surcharges", on no provider list: Jane can not say whose
  // it is, so it feeds no finding (it is counted as something it could not tell).
  "unlisted_fee",
  "pass_through",
  "tax",
  "late_fee",
  "discount",
  "credit",
  "payment",
  "adjustment",
  "other",
] as const;
export type ChargeClass = (typeof CHARGE_CLASSES)[number];

// Which step of the classification decided a line's class.
export const CLASS_SOURCES = ["label_list", "words", "heading", "amount"] as const;
export type ClassSource = (typeof CLASS_SOURCES)[number];

export const SERVICE_KINDS = [
  "internet",
  "phone_line",
  "mobile_line",
  "tv",
  "equipment",
  "other",
] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

export const NOTE_KINDS = ["promo_end", "contract_end", "price_change", "other"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

// What the pure rules can find. `sum_mismatch` is not one of them: lines that do not add up are
// more likely a line the reader left out than a bill that is wrong, so that ends as `needs_review`
// with no findings at all.
export const FINDING_CODES = [
  "promo_ending",
  "promo_expired",
  "price_rose",
  "company_fee",
  "late_fee",
  "duplicate_charge",
  "contract_ending",
] as const;
export type FindingCode = (typeof FINDING_CODES)[number];

export const FINDING_KINDS = ["saving_possible", "cost_ahead", "check"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export const FINDING_PERS = ["month", "once", "none"] as const;
export type FindingPer = (typeof FINDING_PERS)[number];

// ---------------------------------------------------------------------------------------------
// Reading and checking (src/lib/bills/read.ts, validate.ts). Nothing here is measured: these are
// starting values set by rule until real bills exist.

// The most pages a bill may have, checked at upload from the PDF itself.
export const BILL_MAX_PAGES = 40;
// The most charge lines one read can hold: the answer is capped at BILL_READ_MAX_TOKENS.
export const BILL_MAX_LINES = 250;
export const BILL_READ_MAX_TOKENS = 16_000;
// Longest text kept from the bill in each field, in characters.
export const BILL_TEXT_LIMITS = {
  name: 120,
  description: 160,
  heading: 120,
  quote: 300,
  short: 60,
} as const;

// The PDF's text layer is read in at most this long, and a file that takes longer is treated as a
// scan (never a failed upload).
export const PDF_PARSE_MS = 15_000;
// A PDF with fewer characters of text than this per page, on average, is a scan.
export const MIN_TEXT_CHARS_PER_PAGE = 40;
// Two pieces of text are on the same row when their baselines are within this share of the font size.
export const ROW_TOLERANCE_OF_FONT = 0.6;

// A stated amount, in dollars: at most this many whole-dollar digits.
export const MAX_AMOUNT_CENTS = 99_999_999;
// The largest a whole number can be in an integer column of the database. A sum or a count that could
// pass it is capped (findings) or the reading is not used (validation): it can never overflow a column.
export const INT4_MAX = 2_147_483_647;
// A label shorter than this many letters and digits can not be told apart on a page: it verifies nothing.
export const MIN_LABEL_CHARS = 4;

// Dates on a bill that are out of these ranges are dropped, and a bill with no usable bill date
// is `needs_review`.
export const BILL_DATE_YEARS_BACK = 5;
export const PERIOD_DAYS = { min: 20, max: 45 } as const;
export const DUE_DAYS_AFTER_BILL = { min: 0, max: 60 } as const;
export const CONTRACT_END_YEARS = { back: 1, ahead: 10 } as const;

// Account numbers: letters and digits, dashes and spaces dropped.
export const ACCOUNT_LENGTH = { min: 4, max: 24 } as const;
// An account number holds at least this many digits.
export const MIN_ACCOUNT_DIGITS = 4;

// How close the lines' total must be to the total the bill states, in cents.
export const SUM_TOLERANCE_CENTS = 1;
// More than this many unreadable amounts and the reading is not trusted.
export const MAX_DROPPED_AMOUNTS = 2;

// The vendors Jane knows by name. A bill's own vendor name is matched against the aliases once
// both are lowercased and cut down to letters and digits; `other` is anything else. Fee lists per
// vendor are in src/config/bill-fees.ts.
export type Vendor = { key: string; name: string; aliases: readonly string[] };
export const VENDORS: readonly Vendor[] = [
  {
    key: "comcast_business",
    name: "Comcast Business",
    aliases: ["comcastbusiness", "comcast", "xfinitybusiness", "xfinity"],
  },
  {
    key: "att_business",
    name: "AT&T Business",
    aliases: ["attbusiness", "att", "attcorp", "attmobility", "attwireless"],
  },
  {
    key: "verizon_business",
    name: "Verizon Business",
    aliases: ["verizonbusiness", "verizon", "verizonwireless"],
  },
  {
    key: "spectrum_business",
    name: "Spectrum Business",
    aliases: [
      "spectrumbusiness",
      "spectrum",
      "charter",
      "chartercommunications",
      "charterbusiness",
      "spectrumenterprise",
    ],
  },
  {
    key: "cox_business",
    name: "Cox Business",
    aliases: ["coxbusiness", "cox", "coxcommunications"],
  },
  {
    key: "tmobile_business",
    name: "T-Mobile for Business",
    aliases: ["tmobile", "tmobileforbusiness", "tmobilebusiness"],
  },
  {
    key: "frontier_business",
    name: "Frontier Business",
    aliases: ["frontier", "frontierbusiness", "frontiercommunications"],
  },
  {
    key: "lumen_business",
    name: "Lumen",
    aliases: ["lumen", "lumentechnologies", "centurylink", "centurylinkbusiness"],
  },
  { key: "ringcentral", name: "RingCentral", aliases: ["ringcentral"] },
  { key: "nextiva", name: "Nextiva", aliases: ["nextiva"] },
  { key: "8x8", name: "8x8", aliases: ["8x8"] },
];

// ---------------------------------------------------------------------------------------------
// Findings (src/lib/bills/findings.ts, classify.ts). The thresholds and the confidence bases are
// starting values set by rule, NOT measured: nothing here has been checked against real bills yet.
// A person who reads a confidence percent should read it as "how much of the checking passed", not as
// a probability. Change one only with the rule's tests beside it.

// Bump when a rule or a threshold changes, so old findings can be told from new ones.
export const FINDINGS_RULE_VERSION = 2;

// Today is the person's own day ("YYYY-MM-DD", src/lib/today.ts); a window is inclusive at both ends.
export const PROMO_ENDING_DAYS = 60;
export const CONTRACT_ENDING_DAYS = 90;

// A recurring charge rose by at least this much AND this share since the earlier bill.
export const PRICE_ROSE_MIN_CENTS = 100;
export const PRICE_ROSE_MIN_PERCENT = 2;
// A bill's month: two periods this long are the same length, whatever their exact days.
export const WHOLE_MONTH_DAYS = { min: 28, max: 31 } as const;

// Company-set fees are shown when they add up to at least this much AND this share of the bill's
// charges before tax.
export const COMPANY_FEE_MIN_CENTS = 500;
export const COMPANY_FEE_MIN_PERCENT = 3;

// Two identical lines are a duplicate only at or above this amount.
export const DUPLICATE_MIN_CENTS = 500;
// The same one-time charge on the bill before is only a repeat when that bill is this close in time.
export const REPEAT_WITHIN_DAYS = 45;
// The bill before: dated this many days before the bill it is held against. A bill from months ago, or from
// days ago (a corrected copy), is not "the bill before", so a price, or a discount that went, is not
// compared across it.
export const PREVIOUS_BILL_DAYS = { min: 20, max: 45 } as const;

export const BILL_CONFIDENCE = {
  // The rule's own starting percent, before what could not be checked takes some off.
  base: {
    late_fee: 90,
    price_rose: 90,
    promo_ending: 85,
    promo_ending_untied: 70,
    promo_expired: 80,
    company_fee_listed: 85,
    // The provider's page was only seen as a search summary.
    company_fee_listed_unread: 70,
    // Only the bill's own heading ("Surcharges & fees") says it is a fee.
    company_fee_heading: 50,
    duplicate_charge: 65,
    duplicate_charge_repeat: 70,
    contract_ending: 85,
  },
  // Taken off when the lines could not be held to a stated total (a left-out line can't be seen).
  noTotal: 15,
  // Taken off when an evidence line was found on its page but not on its own row.
  pageOnly: 5,
  // Taken off when a PDF with a text layer has evidence that was never checked against it.
  unchecked: 15,
  // A scan or a picture can't be checked against the file: nothing is above this.
  capUnchecked: 70,
  floor: 30,
  // Below this a finding is not shown: it is counted as "could not tell".
  showMin: 50,
} as const;

// Words, as case-insensitive patterns on a line's own label, in the order classify.ts tries them.
export const LATE_FEE_WORDS = String.raw`\b(late (payment )?(fees?|charges?|penalt(y|ies))|late payment|(past due|overdue|delinquen(t|cy)|finance|interest) (fees?|charges?))\b`;
// A credit or a waiver on the bill that takes a late fee back: words in a negative line's label.
export const LATE_CREDIT_WORDS = String.raw`\b(late|waive[dr]?|waiver|past due|overdue|finance)\b`;
export const TAX_WORDS = String.raw`\b(taxe?s?|excise|gross receipts|e-?911|9-?1-?1|988|franchise (fees?|costs?)|relay|municipal)\b`;
export const DISCOUNT_WORDS = String.raw`\b(discount|promo|promotion|promotional offer|offer|bundle|autopay|paperless)\b`;
// ("Other charges" is not here: providers put monthly add-ons under it, so it says nothing about one-time.)
// A heading that says a line is a company fee, a tax, or recurring, one-time, usage or equipment.
export const HEADING_WORDS = {
  fee: String.raw`\b(surcharges?|fees?)\b`,
  tax: String.raw`\b(tax(es)?|government)\b`,
  recurring: String.raw`\b(monthly|recurring|mrc|regular|service details)\b`,
  oneTime: String.raw`\b(one[- ]?time|non[- ]?recurring|nrc|activity since|installation)\b`,
  usage: String.raw`\b(usage|overage|long distance)\b`,
  equipment: String.raw`\b(equipment|device|rental|installment)\b`,
} as const;

// A bill that failed for one of these reasons fails again if it is read again: it is not offered "try again".
export const RETRY_REFUSED_REASONS: readonly string[] = ["not_a_bill", "too_long"];

// A bill that has been "uploaded" or "reading" this long ends as failed, whatever became of its job, so
// its owner is offered "try again" (src/lib/bills/stuck.ts). Longer than all the job runner's waits
// between tries together (1, 5, 30, 120 and 720 minutes: about 14.6 hours), so a read still being
// asked again is never cut off.
export const BILL_READING_MAX_MINUTES = 16 * 60;

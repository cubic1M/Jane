import {
  BILL_CONFIDENCE,
  CONTRACT_ENDING_DAYS,
  PROMO_ENDING_DAYS,
  type BillStatus,
  type CheckLevel,
  type FindingCode,
  type FindingKind,
} from "@/config/bills";
import { dollars } from "./money";
import type { BillFindings, Finding } from "./findings";

// The report a person reads. Every sentence is a template filled with numbers, dates and counts
// from the findings: no sentence is written by a model, and none holds text from the bill (a label
// is shown beside the report as a quote, never inside a sentence). The wording says what the bill
// shows and how much of the checking passed. It never says what to do (switch, cancel, move, file,
// dispute) and never promises a saving: "about", "stated", "may".

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2027-02-20" as "Feb 20, 2027", without a clock or a timezone to move it.
export function longDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${MONTHS[m - 1] ?? "?"} ${d}, ${y}`;
}

const num = (finding: Finding, name: string): number => Number(finding.facts[name] ?? 0);
const day = (finding: Finding, name: string): string => longDay(String(finding.facts[name] ?? ""));
const percent = (tenths: number) => `${(tenths / 10).toFixed(1).replace(/\.0$/, "")}%`;

export type ReportItem = {
  code: FindingCode;
  kind: FindingKind;
  title: string;
  detail: string;
  // "about $12.50 a month", "$9.99 once", or null when the finding has no amount.
  amount: string | null;
  confidencePct: number;
  lineIds: string[];
  noteIds: string[];
};

const money = (cents: number) => dollars(cents);
const amountText = (finding: Finding): string | null => {
  if (finding.per === "none" || finding.amountCents === 0) return null;
  return finding.per === "month"
    ? `about ${money(finding.amountCents)} a month`
    : money(finding.amountCents);
};

const LATE_NOUN: Record<string, string> = {
  late: "a late fee",
  past_due: "a past-due charge",
  finance: "a finance charge",
  interest: "an interest charge",
};

const WORDS: Record<FindingCode, (f: Finding) => { title: string; detail: string }> = {
  // Said as the bill's own label calls it, by a closed set of words (findings.ts lateWordOf): never a
  // late fee for what the label says is a finance charge.
  late_fee: (f) => {
    const noun = LATE_NOUN[String(f.facts.word)] ?? LATE_NOUN.late;
    return {
      title: `${noun[0].toUpperCase()}${noun.slice(1)} of ${money(num(f, "cents"))} is on this bill`,
      detail: `The bill lists ${noun}.`,
    };
  },
  company_fee: (f) => ({
    title: `Company-set fees add up to about ${money(num(f, "cents"))} a month`,
    detail: `${num(f, "feeCount")} ${num(f, "feeCount") === 1 ? "charge" : "charges"} on this bill ${num(f, "feeCount") === 1 ? "is" : "are"} set by the company itself: not taxes, and not required by a government. Together that is about ${percent(num(f, "shareTenths"))} of the charges before tax.`,
  }),
  price_rose: (f) => ({
    title: `One monthly charge went up by about ${money(num(f, "cents"))}`,
    detail: `It was ${money(num(f, "fromCents"))} on the bill dated ${day(f, "earlierBillDate")} and is ${money(num(f, "toCents"))} on this one.`,
  }),
  // "A month" is said only when the discount line's own printed period is a month (findings.ts perOf).
  promo_ending: (f) =>
    f.amountCents > 0
      ? f.per === "month"
        ? {
            title: `A discount worth about ${money(num(f, "cents"))} a month is stated to end on ${day(f, "date")}`,
            detail: `The bill says a promotional price ends on ${day(f, "date")}. The bill may be about ${money(num(f, "cents"))} a month higher after that.`,
          }
        : {
            title: `A discount of ${money(num(f, "cents"))} on this bill is stated to end on ${day(f, "date")}`,
            detail: `The bill says a promotional price ends on ${day(f, "date")}. The bill may be higher after that, by about the amount of that discount.`,
          }
      : {
          title: `The bill states a promotion ends on ${day(f, "date")}`,
          detail: "Jane could not tell which charge the promotion is on, so it shows no amount.",
        },
  promo_expired: (f) => ({
    title:
      f.per === "month"
        ? `A discount of about ${money(num(f, "cents"))} a month on the bill before is not on this one`
        : `A discount of ${money(num(f, "cents"))} on the bill before is not on this one`,
    detail: `That bill stated a promotion would end on ${day(f, "date")}.`,
  }),
  duplicate_charge: (f) =>
    f.facts.earlierBillDate !== undefined
      ? {
          title: `The same one-time charge of ${money(num(f, "cents"))} was on the bill dated ${day(f, "earlierBillDate")} too`,
          detail: "It may be a repeat, or a charge that really does come again.",
        }
      : {
          title: `The same charge of ${money(num(f, "cents"))} appears ${num(f, "count")} times`,
          detail:
            "These lines have the same label, amount and period, for the same service. They may be separate units.",
        },
  contract_ending: (f) => ({
    title: `The bill states an agreement ending on ${day(f, "date")}`,
    detail: "Terms and prices may change when an agreement ends.",
  }),
};

export function reportItem(finding: Finding): ReportItem {
  const { title, detail } = WORDS[finding.code](finding);
  return {
    code: finding.code,
    kind: finding.kind,
    title,
    detail,
    amount: amountText(finding),
    confidencePct: finding.confidencePct,
    lineIds: finding.lineIds,
    noteIds: finding.noteIds,
  };
}

// Why a reading could not be used, in plain words, by its reason code.
export const REASON_TEXT: Record<string, string> = {
  quote_missing: "Some lines Jane read could not be found in your file.",
  sum_mismatch:
    "The lines Jane read do not add up to the total on the bill, so a line may have been missed.",
  unreadable_amounts: "Several amounts on the bill could not be read.",
  dropped_lines:
    "Some lines on the bill could not be read, and the rest do not add up to a total the bill states.",
  unreadable_total: "The total on the bill could not be read.",
  total_not_found: "The total Jane read is not printed in your file.",
  copied_twice: "Jane read one line of the bill as if it were printed twice.",
  amount_too_large: "An amount on the bill is too large to be right.",
  no_bill_date: "Jane could not read the bill's date.",
  bill_date_not_found: "The bill's date, as Jane read it, is not printed in your file.",
  same_bill_twice: "Jane already has this bill.",
  not_a_bill: "This does not look like a phone or internet bill.",
  too_long: "This bill is too long for Jane to read in one go yet.",
  read_failed: "Jane could not read this file. Try again later, or upload a clearer copy.",
};
const UNKNOWN_REASON = "Jane could not use this reading.";

export type BillSummary = {
  status: BillStatus;
  reason: string | null;
  checkLevel: CheckLevel;
  // The lines add up to a total the bill states.
  sumChecked: boolean;
  // That total is printed in the file's own text and the bill's own balance adds up: the reading is complete.
  complete: boolean;
  // The bill prints its previous balance, payments, new charges and total due, and they do not add up.
  balanceOff: boolean;
  // Jane has the provider's own list of fees for this bill's vendor.
  hasFeeList: boolean;
  // A sentence on the bill gives an agreement's end date.
  hasContractSentence: boolean;
  // Some date sentences were printed without a year or a single date, and were not used.
  unusedDates: number;
};

export type Report = {
  state: "reading" | "findings" | "nothing" | "needs_review" | "failed";
  headline: string;
  // The headline in a few words, for the list of bills: it says what the headline says and no more.
  outcome: string;
  items: ReportItem[];
  // What Jane looked at and found fine, and what it could not look at (and why). A check is listed only
  // if it really ran and could have found something.
  checked: string[];
  notChecked: string[];
  // Found but not shown (too unsure), or something Jane could not place.
  hidden: number;
};

const none = (state: Report["state"], headline: string, outcome: string): Report => ({
  state,
  headline,
  outcome,
  items: [],
  checked: [],
  notChecked: [],
  hidden: 0,
});

export function buildReport(bill: BillSummary, result: BillFindings): Report {
  if (bill.status === "uploaded" || bill.status === "reading") {
    return none("reading", "Jane is reading this bill.", "Reading");
  }
  if (bill.status === "failed") {
    return none("failed", REASON_TEXT[bill.reason ?? ""] ?? UNKNOWN_REASON, "Couldn't read");
  }
  if (bill.status === "needs_review") {
    return {
      ...none(
        "needs_review",
        "Jane couldn't check this reading, so it isn't making findings from it.",
        "Couldn't check",
      ),
      notChecked: [REASON_TEXT[bill.reason ?? ""] ?? UNKNOWN_REASON],
    };
  }

  const fromPicture = bill.checkLevel !== "text_checked";
  const { looked } = result;
  // A check is listed only if it was held against something: a price check that matched no charge to the
  // bill before did not run.
  const ranRepeats = bill.complete && looked.repeatLines > 0;
  const ranChanges = bill.complete && looked.priceCompared > 0 && looked.earlierBillDate !== null;
  const fees = bill.hasFeeList && bill.sumChecked;

  // What Jane saw, in words that claim no more than was looked for: each line is here only because the check
  // ran on this bill and could have fired, and none for a kind of finding that was found and held back.
  const held = new Set(result.hiddenCodes ?? []);
  const checked: string[] = [];
  if (bill.sumChecked) checked.push("The lines add up to the charges the bill states.");
  if (looked.lateFeeCredited > 0) {
    checked.push(
      "A late fee on this bill has a credit or a waiver beside it on the same bill, so Jane did not flag it.",
    );
  } else if (!held.has("late_fee")) checked.push("Jane saw no late fee on this bill.");
  if (fees && !held.has("company_fee")) {
    checked.push("Jane saw no company-set fees large enough to stand out.");
  }
  if (!held.has("promo_ending") && !held.has("promo_expired")) {
    checked.push(
      `Jane saw no promotion end date on this bill within the next ${PROMO_ENDING_DAYS} days.`,
    );
  }
  if (bill.hasContractSentence && !held.has("contract_ending")) {
    checked.push(
      `Jane saw no agreement end date on this bill within the next ${CONTRACT_ENDING_DAYS} days.`,
    );
  }
  if (ranRepeats && !held.has("duplicate_charge")) {
    checked.push("Jane saw no charge listed twice for the same service.");
  }
  if (ranChanges && !held.has("price_rose")) {
    checked.push(
      `Jane compared ${looked.priceCompared} monthly ${looked.priceCompared === 1 ? "charge" : "charges"} with the bill dated ${longDay(looked.earlierBillDate ?? "")}, and none was higher by enough to flag.`,
    );
  }

  // What was not, and why.
  const notChecked: string[] = [];
  if (fromPicture) {
    notChecked.push(
      "The file is a picture or a scan, so the lines could not be checked against it. Nothing below is more than 70% sure.",
    );
  }
  if (!bill.sumChecked) {
    notChecked.push(
      "The bill states no total to hold the lines against, so a missed line can't be ruled out.",
    );
  } else if (bill.balanceOff) {
    notChecked.push(
      "The previous balance, payments, new charges and total due on the bill do not add up, so a line may have been missed, or a total may be only part of the bill.",
    );
  } else if (!bill.complete) {
    notChecked.push(
      "The bill's total could not be found in the file's text, so a missed line can't be ruled out.",
    );
  }
  if (!bill.complete) {
    notChecked.push(
      "Price changes, ended discounts and charges listed twice are looked for only when the lines add up to a total printed in the file and the bill's own balance adds up, so they were not looked for.",
    );
  } else {
    if (looked.earlierBillDate === null) {
      notChecked.push(
        "Price changes and ended discounts need the bill before from the same account (dated about a month earlier) that was also read completely.",
      );
    } else if (looked.priceCompared === 0) {
      notChecked.push(
        `Jane could not match any monthly charge on this bill to the same charge on the bill dated ${longDay(looked.earlierBillDate)} (the labels, periods, places or counts did not line up), so price changes were not checked.`,
      );
    }
    if (looked.repeatLines === 0) {
      notChecked.push(
        "Charges listed twice can only be found when a line is tied to a service on the bill, so they were not looked for.",
      );
    }
  }
  if (!bill.hasFeeList) {
    notChecked.push(
      "Jane has no list of this provider's fees, so it can't tell which charges the company sets itself.",
    );
  } else if (!bill.sumChecked) {
    notChecked.push(
      "Company-set fees are measured against the bill's stated total, which this bill does not give, so they were not looked for.",
    );
  }
  if (!bill.hasContractSentence) {
    notChecked.push("The bill shows no end date for an agreement, so that could not be checked.");
  }
  if (bill.unusedDates > 0) {
    notChecked.push(
      `${bill.unusedDates} ${bill.unusedDates === 1 ? "date" : "dates"} on the bill ${bill.unusedDates === 1 ? "was" : "were"} printed without a year, or as a range, so ${bill.unusedDates === 1 ? "it was" : "they were"} not used.`,
    );
  }
  if (result.hidden > 0) {
    notChecked.push(
      `${result.hidden} possible ${result.hidden === 1 ? "finding" : "findings"} could not be confirmed, so ${result.hidden === 1 ? "it is" : "they are"} not shown.`,
    );
  }

  if (result.findings.length === 0) {
    // "Nothing to flag" is a claim: it is made only for what was checked, and when nothing was left
    // unconfirmed.
    const [headline, outcome] =
      result.hidden > 0
        ? ["Jane found nothing it was sure enough to flag.", "Nothing sure enough to flag"]
        : fromPicture
          ? [
              "Jane read this bill from a picture and found nothing to flag.",
              "Read from a picture: nothing to flag",
            ]
          : !bill.complete
            ? [
                "Jane found nothing to flag in what it could check.",
                "Nothing to flag in what was checked",
              ]
            : ["Jane checked this bill and found nothing to flag.", "Nothing to flag"];
    return {
      state: "nothing",
      headline,
      outcome,
      items: [],
      checked,
      notChecked,
      hidden: result.hidden,
    };
  }

  const count = result.findings.length;
  return {
    state: "findings",
    headline: `${count} ${count === 1 ? "thing" : "things"} on this bill may be worth a look.`,
    outcome: `${count} to look at`,
    items: result.findings.map(reportItem),
    checked: [],
    notChecked,
    hidden: result.hidden,
  };
}

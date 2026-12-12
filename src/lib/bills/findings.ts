import {
  BILL_CONFIDENCE,
  COMPANY_FEE_MIN_CENTS,
  COMPANY_FEE_MIN_PERCENT,
  CONTRACT_ENDING_DAYS,
  DUPLICATE_MIN_CENTS,
  INT4_MAX,
  LATE_FEE_WORDS,
  MIN_LABEL_CHARS,
  PREVIOUS_BILL_DAYS,
  PRICE_ROSE_MIN_CENTS,
  PRICE_ROSE_MIN_PERCENT,
  PROMO_ENDING_DAYS,
  WHOLE_MONTH_DAYS,
  type BillStatus,
  type ChargeClass,
  type CheckLevel,
  type ClassSource,
  type FindingCode,
  type FindingKind,
  type FindingPer,
  type NoteKind,
  type QuoteLevel,
} from "@/config/bills";
import { addDays, daysBetween } from "@/lib/dates";
import { sameQuantity } from "./quantity";
import { tokens } from "./text";

// What a bill shows that may be worth a look, worked out by pure functions of the rows the checks
// kept: no model, no outside number, no "what others pay". Each rule says what it found and how much
// of the checking behind it passed; none says what to do about it. Nothing here reads the clock:
// `today` is the person's own day, "YYYY-MM-DD" (src/lib/today.ts).
//
// A wrong finding is the worst thing this can show, and "could not tell" is always fine, so every rule
// stands only on what code has verified:
// - only a bill whose reading passed every check (`read`) is looked at;
// - a rule that depends on the reading being COMPLETE (an ended discount, a repeated charge, a price
//   rise) runs only when the bill states a total that its lines add up to AND that total is printed in
//   the file's own text, on every bill it uses: a line the reader left out can't be seen otherwise;
// - a date comes only from a sentence that prints it (validate.ts), a company-set fee only from the
//   provider's own list (classify.ts), a discount only from a line classed as one.

export type RuleLine = {
  id: string;
  position: number;
  description: string;
  // The whole line as the reader copied it: only to see whether it says how many (quantity.ts).
  quote?: string;
  sectionHeading: string;
  amountCents: number;
  isSubtotal: boolean;
  chargeClass: ChargeClass;
  classSource: ClassSource;
  // Whether the provider's page behind a fee-list decision was read; null when no list decided it.
  pageRead: boolean | null;
  periodStart: string | null;
  periodEnd: string | null;
  servicePosition: number | null;
  quoteLevel: QuoteLevel | null;
};
export type RuleNote = {
  id: string;
  position: number;
  kind: NoteKind;
  onDate: string | null;
  linePosition: number | null;
  quoteLevel: QuoteLevel | null;
};
// What the bill says is being bought, as printed.
export type RuleService = {
  position: number;
  kind: string;
  name: string | null;
  speedDownMbps: number | null;
  speedUpMbps: number | null;
  lineCount: number | null;
  // Where it is: two sites under one account are two services (printed values only).
  phoneNumber?: string | null;
  serviceAddress?: string | null;
};
export type RuleBill = {
  id: string;
  billDate: string;
  accountHash: string | null;
  status: BillStatus;
  checkLevel: CheckLevel;
  // Whether the lines add up to a total the bill states.
  sumChecked: boolean;
  // Whether that total is itself printed in the file's text (a PDF with a text layer).
  totalInFile: boolean;
  // The bill's own balance: previous balance, less payments, plus new charges, equals the total due. Null
  // when the bill does not print all four. False means a missed line, or a total that is a section's.
  statementAddsUp?: boolean | null;
  // The period the bill's header prints, checked against the file.
  periodStart?: string | null;
  periodEnd?: string | null;
  // For the report: whose bill, and why it ended as it did.
  vendorKey?: string | null;
  reason?: string | null;
  services: RuleService[];
  lines: RuleLine[];
  notes: RuleNote[];
};

// The reading is complete: nothing the reader left out can be hiding behind a total it made up, and the
// bill's own balance, where it prints one, adds up.
export const isComplete = (bill: RuleBill): boolean =>
  bill.sumChecked && bill.totalInFile && bill.statementAddsUp !== false;

export type Finding = {
  code: FindingCode;
  kind: FindingKind;
  amountCents: number;
  per: FindingPer;
  confidencePct: number;
  // The rows it rests on (they can be on an earlier bill).
  lineIds: string[];
  noteIds: string[];
  // The figures its sentence is built from. Dates, cents and counts only: never text from the bill.
  facts: Record<string, string | number>;
};

// A sum or a count that goes into a whole-number column can not pass it.
const cap = (cents: number) => Math.min(Math.max(cents, 0), INT4_MAX);

type Evidence = { quoteLevel: QuoteLevel | null; checkLevel: CheckLevel };

// How sure, in percent: the rule's own starting value, less what could not be checked.
export function confidence(base: number, bill: RuleBill, evidence: Evidence[]): number {
  const C = BILL_CONFIDENCE;
  let pct = base;
  if (!isComplete(bill)) pct -= C.noTotal;
  if (evidence.some((e) => e.quoteLevel === "page")) pct -= C.pageOnly;
  if (evidence.some((e) => e.checkLevel === "text_checked" && e.quoteLevel === null)) {
    pct -= C.unchecked;
  }
  if (bill.checkLevel !== "text_checked" || evidence.some((e) => e.checkLevel !== "text_checked")) {
    pct = Math.min(pct, C.capUnchecked);
  }
  return Math.max(C.floor, Math.round(pct));
}

const evidenceOf = (bill: RuleBill, rows: { quoteLevel: QuoteLevel | null }[]): Evidence[] =>
  rows.map((row) => ({ quoteLevel: row.quoteLevel, checkLevel: bill.checkLevel }));

const charges = (bill: Pick<RuleBill, "lines">) => bill.lines.filter((l) => !l.isSubtotal);
// A line's label as its words: "Line 1-2" and "Line 12" are different keys, and a blank label has none.
const key = (line: RuleLine) => tokens(line.description).join(" ");
const hasLabel = (line: RuleLine) => key(line).replaceAll(" ", "").length >= MIN_LABEL_CHARS;

// ---------------------------------------------------------------------------------------------

const lateWords = new RegExp(LATE_FEE_WORDS, "i");
const WAIVED = /\b(waive[dr]?|waiver)\b/i;
const TAKEN_BACK = /\b(waive[dr]?|waiver|reversal|reversed|credit|credited|adjustment)\b/i;

// What a late-fee line's own label calls it, as a closed set of words the report can say without quoting
// the bill: "a late fee", "a past-due charge", "a finance charge", "an interest charge".
export type LateWord = "late" | "past_due" | "finance" | "interest";
export function lateWordOf(label: string): LateWord {
  if (/\bfinance\b/i.test(label)) return "finance";
  if (/\binterest\b/i.test(label)) return "interest";
  if (/\b(past due|overdue|delinquen(t|cy))\b/i.test(label)) return "past_due";
  return "late";
}

// The late fees on the bill, and which of them the bill itself takes back. A fee is taken back only by
// (a) its own label saying it is waived, or (b) a negative line that is neither a discount nor a payment and
// whose label names a late, past-due or finance charge, or whose amount is exactly the fee's and whose
// label says waived, reversed, credit or adjustment. Each credit takes back at most one fee: an unrelated
// credit of the same amount (an autopay discount), or a credit that only has "waived" in its words (an
// installation fee), takes back nothing.
function lateFeeSplit(bill: RuleBill) {
  const fees = charges(bill).filter((l) => l.chargeClass === "late_fee" && l.amountCents > 0);
  const credits = charges(bill).filter(
    (l) => l.amountCents < 0 && l.chargeClass !== "payment" && l.chargeClass !== "discount",
  );
  const used = new Set<string>();
  const shown: RuleLine[] = [];
  const credited: RuleLine[] = [];
  for (const fee of fees) {
    if (WAIVED.test(fee.description)) {
      credited.push(fee);
      continue;
    }
    const credit = credits.find(
      (c) =>
        !used.has(c.id) &&
        (lateWords.test(c.description) ||
          (c.amountCents === -fee.amountCents && TAKEN_BACK.test(c.description))),
    );
    if (credit) {
      used.add(credit.id);
      credited.push(fee);
    } else shown.push(fee);
  }
  return { shown, credited };
}

// A late fee on the bill that the bill does not also credit.
export function lateFees(bill: RuleBill): Finding[] {
  return lateFeeSplit(bill).shown.map((line) => ({
    code: "late_fee" as const,
    kind: "check" as const,
    amountCents: cap(line.amountCents),
    per: "once" as const,
    confidencePct: confidence(BILL_CONFIDENCE.base.late_fee, bill, evidenceOf(bill, [line])),
    lineIds: [line.id],
    noteIds: [],
    facts: { cents: cap(line.amountCents), word: lateWordOf(line.description) },
  }));
}

// What the bill's charges before tax come to, and the lines that count as fees of a kind, for the
// thresholds below.
function feeSums(bill: Pick<RuleBill, "lines">, fees: RuleLine[]) {
  const total = fees.reduce((sum, l) => sum + l.amountCents, 0);
  const beforeTax = charges(bill)
    .filter((l) => l.amountCents > 0 && l.chargeClass !== "tax" && l.chargeClass !== "pass_through")
    .reduce((sum, l) => sum + l.amountCents, 0);
  const real = total >= COMPANY_FEE_MIN_CENTS && total * 100 >= COMPANY_FEE_MIN_PERCENT * beforeTax;
  return { total, beforeTax, real };
}

// Fees the company sets itself (not taxes, not required by a government), when they are a real part
// of the bill: at least COMPANY_FEE_MIN_CENTS and COMPANY_FEE_MIN_PERCENT of the charges before tax.
// Only the provider's own list says a charge is a company fee: a heading on the bill never does.
export function companyFees(bill: RuleBill): Finding[] {
  // A share of "the charges before tax" is only as good as the lines that add up to it: with no stated
  // total to hold them against, a line may be missing and the share too high.
  if (!bill.sumChecked) return [];
  const fees = charges(bill).filter(
    (l) => l.chargeClass === "company_fee" && l.classSource === "label_list" && l.amountCents > 0,
  );
  if (fees.length === 0) return [];
  const { total, beforeTax, real } = feeSums(bill, fees);
  if (!real) return [];
  const base = fees.every((l) => l.pageRead === true)
    ? BILL_CONFIDENCE.base.company_fee_listed
    : BILL_CONFIDENCE.base.company_fee_listed_unread;
  return [
    {
      code: "company_fee",
      kind: "check",
      amountCents: cap(total),
      per: "month",
      confidencePct: confidence(base, bill, evidenceOf(bill, fees)),
      lineIds: fees.map((l) => l.id),
      noteIds: [],
      facts: {
        cents: cap(total),
        beforeTaxCents: cap(beforeTax),
        feeCount: fees.length,
        // Tenths of a percent, so a share is whole numbers like everything else in facts.
        shareTenths: Math.round((total * 1000) / Math.max(beforeTax, 1)),
      },
    },
  ];
}

// Charges under a heading that says "fees" or "surcharges" that the provider's list does not name, when
// they would be a real part of the bill: something Jane could not place, and says so instead of
// calling them company fees.
export function unplacedFeeCount(bill: Pick<RuleBill, "lines" | "sumChecked">): number {
  if (!bill.sumChecked) return 0;
  const fees = bill.lines.filter(
    (l) => !l.isSubtotal && l.chargeClass === "unlisted_fee" && l.amountCents > 0,
  );
  if (fees.length === 0) return 0;
  return feeSums(bill, fees).real ? 1 : 0;
}

const inWindow = (date: string, today: string, days: number) =>
  date >= today && date <= addDays(today, days);

const periodDays = (line: RuleLine) =>
  line.periodStart && line.periodEnd ? daysBetween(line.periodStart, line.periodEnd) + 1 : null;
// A bill's month is 28 to 31 days long, so Oct 18 to Nov 17 and Nov 18 to Dec 17 are both one month.
const wholeMonth = (days: number) => days >= WHOLE_MONTH_DAYS.min && days <= WHOLE_MONTH_DAYS.max;
// "A month" is said of an amount only when the line's own printed period is a month.
const perOf = (line: RuleLine): FindingPer => {
  const days = periodDays(line);
  return days !== null && wholeMonth(days) ? "month" : "once";
};
// Whether `earlier` is the bill before `bill`: dated PREVIOUS_BILL_DAYS before it.
export const isPreviousBill = (earlier: RuleBill, bill: RuleBill): boolean => {
  const days = daysBetween(earlier.billDate, bill.billDate);
  return days >= PREVIOUS_BILL_DAYS.min && days <= PREVIOUS_BILL_DAYS.max;
};

// A promotion the bill says ends within PROMO_ENDING_DAYS, by a date its sentence prints. If the sentence
// is tied to a line that is a discount, the finding says what that discount is worth a month; otherwise
// only the date. A line that is not a discount (a payment, a credit) is never what a promotion ends.
export function promoEnding(bill: RuleBill, today: string): Finding[] {
  // One finding a date: a sentence tied to its discount says more than one that is not, so it wins when
  // the bill says the same date twice.
  const found = new Map<string, Finding>();
  for (const note of bill.notes) {
    if (note.kind !== "promo_end" || !note.onDate) continue;
    if (!inWindow(note.onDate, today, PROMO_ENDING_DAYS)) continue;
    const line =
      note.linePosition === null
        ? undefined
        : charges(bill).find(
            (l) =>
              l.position === note.linePosition && l.chargeClass === "discount" && l.amountCents < 0,
          );
    if (found.has(note.onDate) && !(line && found.get(note.onDate)?.amountCents === 0)) continue;
    found.set(
      note.onDate,
      line
        ? {
            code: "promo_ending",
            kind: "cost_ahead",
            amountCents: cap(-line.amountCents),
            per: perOf(line),
            confidencePct: confidence(
              BILL_CONFIDENCE.base.promo_ending,
              bill,
              evidenceOf(bill, [line, note]),
            ),
            lineIds: [line.id],
            noteIds: [note.id],
            facts: { cents: cap(-line.amountCents), date: note.onDate },
          }
        : {
            code: "promo_ending",
            kind: "check",
            amountCents: 0,
            per: "none",
            confidencePct: confidence(
              BILL_CONFIDENCE.base.promo_ending_untied,
              bill,
              evidenceOf(bill, [note]),
            ),
            lineIds: [],
            noteIds: [note.id],
            facts: { date: note.onDate },
          },
    );
  }
  return [...found.values()];
}

// A discount that was on the bill before and is gone from this one, because a promotion ended. It stands
// only on a sentence on the earlier bill that is tied to THAT discount line and prints a date after that
// bill and on or before this one, and only when no discount of the same amount is still on this bill
// (that would be the line under another label, not an ended promotion). Both readings must be complete.
export function promoExpired(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  if (!earlier || !isComplete(bill) || !isComplete(earlier) || !isPreviousBill(earlier, bill)) {
    return [];
  }
  const now = charges(bill);
  const labels = new Set(now.map(key));
  const out: Finding[] = [];
  for (const old of charges(earlier)) {
    if (old.chargeClass !== "discount" || old.amountCents >= 0) continue;
    if (labels.has(key(old))) continue;
    if (now.some((l) => l.chargeClass === "discount" && l.amountCents === old.amountCents))
      continue;
    const ended = earlier.notes.find(
      (n) =>
        n.kind === "promo_end" &&
        n.linePosition === old.position &&
        n.onDate !== null &&
        n.onDate > earlier.billDate &&
        n.onDate <= bill.billDate,
    );
    if (!ended) continue;
    out.push({
      code: "promo_expired",
      kind: "cost_ahead",
      amountCents: cap(-old.amountCents),
      per: perOf(old),
      confidencePct: confidence(BILL_CONFIDENCE.base.promo_expired, bill, [
        { quoteLevel: ended.quoteLevel, checkLevel: earlier.checkLevel },
        { quoteLevel: old.quoteLevel, checkLevel: earlier.checkLevel },
      ]),
      lineIds: [old.id],
      noteIds: [ended.id],
      facts: {
        cents: cap(-old.amountCents),
        date: ended.onDate ?? "",
        earlierBillDate: earlier.billDate,
      },
    });
  }
  return out;
}

const RECURRING: ChargeClass[] = ["recurring", "equipment"];

// How long a line's charge is for, in days: the period it prints for itself, else the bill's own period,
// and that only when it is a whole month (a part month on a first bill is not a month's charge).
function chargeDays(bill: RuleBill, line: RuleLine): number | null {
  const own = periodDays(line);
  if (own !== null) return own;
  const header =
    bill.periodStart && bill.periodEnd ? daysBetween(bill.periodStart, bill.periodEnd) + 1 : null;
  return header !== null && wholeMonth(header) ? header : null;
}

// What a bill says a line is for, to be the same on both bills: its service, as printed.
function serviceOf(bill: RuleBill, line: RuleLine): RuleService | null | undefined {
  if (line.servicePosition === null) return null;
  return bill.services.find((s) => s.position === line.servicePosition);
}
const nameKey = (s: RuleService) => tokens(s.name ?? "").join(" ");
const addressKey = (s: RuleService) => tokens(s.serviceAddress ?? "").join(" ");
const phoneKey = (s: RuleService) => {
  const digits = (s.phoneNumber ?? "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : "";
};
// Two sites under one account are two services: where each prints a place, it must be the same place. When
// a bill has another service of the same kind and name, only a printed, equal address or number says which
// is which.
const sameService = (a: RuleService, b: RuleService, billA: RuleBill, billB: RuleBill): boolean => {
  if (
    a.kind !== b.kind ||
    nameKey(a) !== nameKey(b) ||
    a.speedDownMbps !== b.speedDownMbps ||
    a.speedUpMbps !== b.speedUpMbps ||
    a.lineCount !== b.lineCount
  ) {
    return false;
  }
  const [addrA, addrB, phoneA, phoneB] = [addressKey(a), addressKey(b), phoneKey(a), phoneKey(b)];
  if ((addrA && addrB && addrA !== addrB) || (phoneA && phoneB && phoneA !== phoneB)) return false;
  const twin = (bill: RuleBill, s: RuleService) =>
    bill.services.some(
      (o) => o.position !== s.position && o.kind === s.kind && nameKey(o) === nameKey(s),
    );
  if (twin(billA, a) || twin(billB, b)) return Boolean((addrA && addrB) || (phoneA && phoneB));
  return true;
};

type Pair = { line: RuleLine; was: RuleLine };

// The monthly charges of this bill that can be held against the same charge on the bill before, and no
// others: the bill before is a complete reading dated about a month earlier; the label is the same words,
// once on each bill; the charge is for a month on both (by its own period, else the bill's); it is for
// the same number of things (what the line says, when it says); and, where a bill lists services, it is
// tied to the same one, at the same place, with the same speed and number of lines.
function comparablePairs(bill: RuleBill, earlier: RuleBill | undefined): Pair[] {
  if (!earlier || !isComplete(bill) || !isComplete(earlier) || !isPreviousBill(earlier, bill)) {
    return [];
  }
  const recurring = (b: RuleBill) =>
    charges(b).filter((l) => RECURRING.includes(l.chargeClass) && l.amountCents > 0 && hasLabel(l));
  const before = recurring(earlier);
  const now = recurring(bill);
  const out: Pair[] = [];
  for (const line of now) {
    const same = (l: RuleLine) => key(l) === key(line);
    const old = before.filter(same);
    if (old.length !== 1 || now.filter(same).length !== 1) continue;
    const [was] = old;
    const [a, b] = [chargeDays(bill, line), chargeDays(earlier, was)];
    if (a === null || b === null || !wholeMonth(a) || !wholeMonth(b)) continue;
    if (!sameQuantity(line.quote ?? line.description, was.quote ?? was.description)) continue;
    if (bill.services.length > 0 || earlier.services.length > 0) {
      const [mine, theirs] = [serviceOf(bill, line), serviceOf(earlier, was)];
      if (!mine || !theirs || !sameService(mine, theirs, bill, earlier)) continue;
    }
    out.push({ line, was });
  }
  return out;
}

// How many monthly charges were held against the bill before: what "no monthly charge was higher" rests on.
export const priceComparisons = (bill: RuleBill, earlier: RuleBill | undefined): number =>
  comparablePairs(bill, earlier).length;

// A recurring charge that is higher than on the bill before: by at least PRICE_ROSE_MIN_CENTS and
// PRICE_ROSE_MIN_PERCENT (see comparablePairs for what may be held against what).
export function priceRose(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  const out: Finding[] = [];
  for (const { line, was } of comparablePairs(bill, earlier)) {
    const rise = line.amountCents - was.amountCents;
    if (rise < PRICE_ROSE_MIN_CENTS) continue;
    if (rise * 100 < PRICE_ROSE_MIN_PERCENT * was.amountCents) continue;
    out.push({
      code: "price_rose",
      kind: "check",
      amountCents: cap(rise),
      per: "month",
      confidencePct: confidence(BILL_CONFIDENCE.base.price_rose, bill, [
        ...evidenceOf(bill, [line]),
        { quoteLevel: was.quoteLevel, checkLevel: earlier!.checkLevel },
      ]),
      lineIds: [line.id, was.id],
      noteIds: [],
      facts: {
        fromCents: cap(was.amountCents),
        toCents: cap(line.amountCents),
        cents: cap(rise),
        earlierBillDate: earlier!.billDate,
      },
    });
  }
  return out;
}

const NOT_DUPLICATED: ChargeClass[] = [
  "tax",
  "pass_through",
  "payment",
  "discount",
  "credit",
  "unlisted_fee",
];

// A service whose lines are a count of seats or lines: identical lines under it are the count, not a
// mistake.
export const isCounted = (service: Pick<RuleService, "kind" | "lineCount">) =>
  service.lineCount !== null || service.kind === "phone_line" || service.kind === "mobile_line";

// The charge lines the repeat rule can look at within one bill: tied to a service that is not a count.
export function repeatLines(bill: RuleBill): RuleLine[] {
  return charges(bill).filter((line) => {
    if (line.amountCents < DUPLICATE_MIN_CENTS || NOT_DUPLICATED.includes(line.chargeClass)) {
      return false;
    }
    if (!hasLabel(line) || line.servicePosition === null) return false;
    const service = bill.services.find((s) => s.position === line.servicePosition);
    return service !== undefined && !isCounted(service);
  });
}

// The same charge twice on one bill, only when both lines are explicitly tied to the same service and
// that service is not a count of seats or lines; or a one-time charge repeated on the bill just before.
// Both readings must be complete (the reader copying one printed row twice is caught in validate.ts).
export function duplicateCharges(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  if (!isComplete(bill)) return [];
  const out: Finding[] = [];
  const groups = new Map<string, RuleLine[]>();
  for (const line of repeatLines(bill)) {
    const id = [
      key(line),
      line.amountCents,
      line.periodStart,
      line.periodEnd,
      line.servicePosition,
    ].join("|");
    groups.set(id, [...(groups.get(id) ?? []), line]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [first] = group;
    out.push({
      code: "duplicate_charge",
      kind: "check",
      amountCents: cap(first.amountCents * (group.length - 1)),
      per: "once",
      confidencePct: confidence(
        BILL_CONFIDENCE.base.duplicate_charge,
        bill,
        evidenceOf(bill, group),
      ),
      lineIds: group.map((l) => l.id),
      noteIds: [],
      facts: { cents: cap(first.amountCents), count: group.length },
    });
  }
  // The same one-time charge on the bill before (the same window as the price rule uses: a corrected copy
  // from days ago is not "the bill before").
  if (earlier && isComplete(earlier) && isPreviousBill(earlier, bill)) {
    for (const line of charges(bill)) {
      if (line.chargeClass !== "one_time" || line.amountCents < DUPLICATE_MIN_CENTS) continue;
      if (!hasLabel(line)) continue;
      const twin = charges(earlier).find(
        (l) =>
          l.chargeClass === "one_time" &&
          key(l) === key(line) &&
          l.amountCents === line.amountCents,
      );
      if (!twin) continue;
      out.push({
        code: "duplicate_charge",
        kind: "check",
        amountCents: cap(line.amountCents),
        per: "once",
        confidencePct: confidence(BILL_CONFIDENCE.base.duplicate_charge_repeat, bill, [
          ...evidenceOf(bill, [line]),
          { quoteLevel: twin.quoteLevel, checkLevel: earlier.checkLevel },
        ]),
        lineIds: [line.id, twin.id],
        noteIds: [],
        facts: { cents: cap(line.amountCents), earlierBillDate: earlier.billDate },
      });
    }
  }
  return out;
}

// An agreement a sentence on the bill says ends within CONTRACT_ENDING_DAYS, by a date that sentence
// prints. The header's date alone, with no sentence, is nothing. Rare on a bill, so most reports say
// they could not look.
export function contractEnding(bill: RuleBill, today: string): Finding[] {
  const dates = new Map<string, string[]>();
  for (const note of bill.notes) {
    if (
      note.kind === "contract_end" &&
      note.onDate &&
      inWindow(note.onDate, today, CONTRACT_ENDING_DAYS)
    ) {
      dates.set(note.onDate, [...(dates.get(note.onDate) ?? []), note.id]);
    }
  }
  return [...dates].map(([date, noteIds]) => {
    const notes = bill.notes.filter((n) => noteIds.includes(n.id));
    return {
      code: "contract_ending" as const,
      kind: "check" as const,
      amountCents: 0,
      per: "none" as const,
      confidencePct: confidence(
        BILL_CONFIDENCE.base.contract_ending,
        bill,
        evidenceOf(bill, notes),
      ),
      lineIds: [],
      noteIds,
      facts: { date },
    };
  });
}

// ---------------------------------------------------------------------------------------------

// What the rules really looked at, for a report that lists a check only if it ran and could have found
// something.
export type Looked = {
  // The bill before, when it could be held against this one: a complete reading, dated about a month earlier.
  earlierBillDate: string | null;
  // How many monthly charges were held against it.
  priceCompared: number;
  // How many charge lines the rule for the same charge twice in one bill could look at.
  repeatLines: number;
  // Late fees on this bill that the bill itself credits or waives.
  lateFeeCredited: number;
};
const NOTHING_LOOKED: Looked = {
  earlierBillDate: null,
  priceCompared: 0,
  repeatLines: 0,
  lateFeeCredited: 0,
};

export type BillFindings = {
  // Shown: at least BILL_CONFIDENCE.showMin sure, most sure first.
  findings: Finding[];
  // Found but not shown (too unsure), or something Jane could not place (a fee under a "fees" heading that
  // the provider's list does not name): the report says it could not tell, and does not say "nothing".
  hidden: number;
  // The kinds of finding among those hidden (the fees Jane could not place count as company fees), so a
  // report never says it saw none of a kind it found and held back.
  hiddenCodes?: FindingCode[];
  looked: Looked;
};

const order = (a: Finding, b: Finding) =>
  b.confidencePct - a.confidencePct ||
  b.amountCents - a.amountCents ||
  a.code.localeCompare(b.code);

// Every rule on one bill, against the bill just before it on the same account.
export function findingsFor(
  bill: RuleBill,
  earlier: RuleBill | undefined,
  today: string,
): BillFindings {
  if (bill.status !== "read") return { findings: [], hidden: 0, looked: NOTHING_LOOKED };
  const all = [
    ...lateFees(bill),
    ...companyFees(bill),
    ...promoEnding(bill, today),
    ...promoExpired(bill, earlier),
    ...priceRose(bill, earlier),
    ...duplicateCharges(bill, earlier),
    ...contractEnding(bill, today),
  ];
  const shown = all.filter((f) => f.confidencePct >= BILL_CONFIDENCE.showMin);
  const unplaced = unplacedFeeCount(bill);
  const hiddenCodes = new Set<FindingCode>(
    all.filter((f) => f.confidencePct < BILL_CONFIDENCE.showMin).map((f) => f.code),
  );
  if (unplaced > 0) hiddenCodes.add("company_fee");
  return {
    findings: shown.sort(order),
    hidden: all.length - shown.length + unplaced,
    hiddenCodes: [...hiddenCodes],
    looked: {
      earlierBillDate:
        earlier && isComplete(bill) && isComplete(earlier) && isPreviousBill(earlier, bill)
          ? earlier.billDate
          : null,
      priceCompared: priceComparisons(bill, earlier),
      repeatLines: isComplete(bill) ? repeatLines(bill).length : 0,
      lateFeeCredited: lateFeeSplit(bill).credited.length,
    },
  };
}

// The bill before, for a bill: among the account's read bills dated a month earlier (PREVIOUS_BILL_DAYS),
// the one the most of this bill's monthly charges can be held against (two invoices on one account can
// share a date: internet and voice), the latest of those when several tie. None when no bill of the
// account is dated a month earlier.
export function billBefore(bill: RuleBill, others: RuleBill[]): RuleBill | undefined {
  if (bill.accountHash === null) return undefined;
  const near = others
    .filter(
      (other) =>
        other.id !== bill.id &&
        other.accountHash === bill.accountHash &&
        other.status === "read" &&
        other.billDate < bill.billDate &&
        isPreviousBill(other, bill),
    )
    .sort((a, b) => b.billDate.localeCompare(a.billDate) || a.id.localeCompare(b.id));
  let best = near[0];
  let most = best ? priceComparisons(bill, best) : 0;
  for (const other of near.slice(1)) {
    const pairs = priceComparisons(bill, other);
    if (pairs > most) [best, most] = [other, pairs];
  }
  return best;
}

// The findings of every bill in a set: bills are grouped by account, and each is held against its bill
// before (billBefore; a bill uploaded twice is never its own "earlier"). A bill with no account hash has
// nothing to be compared with.
export function buildFindings(bills: RuleBill[], today: string): Map<string, BillFindings> {
  const result = new Map<string, BillFindings>();
  for (const bill of bills) result.set(bill.id, findingsFor(bill, billBefore(bill, bills), today));
  return result;
}

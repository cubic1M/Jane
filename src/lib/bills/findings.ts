import {
  BILL_CONFIDENCE,
  COMPANY_FEE_MIN_CENTS,
  COMPANY_FEE_MIN_PERCENT,
  CONTRACT_ENDING_DAYS,
  DUPLICATE_MIN_CENTS,
  INT4_MAX,
  MIN_LABEL_CHARS,
  PRICE_ROSE_MIN_CENTS,
  PRICE_ROSE_MIN_PERCENT,
  PROMO_ENDING_DAYS,
  REPEAT_WITHIN_DAYS,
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
  services: RuleService[];
  lines: RuleLine[];
  notes: RuleNote[];
};

// The reading is complete: nothing the reader left out can be hiding behind a total it made up.
export const isComplete = (bill: RuleBill): boolean => bill.sumChecked && bill.totalInFile;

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

// A late fee on the bill.
export function lateFees(bill: RuleBill): Finding[] {
  return charges(bill)
    .filter((l) => l.chargeClass === "late_fee" && l.amountCents > 0)
    .map((line) => ({
      code: "late_fee" as const,
      kind: "check" as const,
      amountCents: cap(line.amountCents),
      per: "once" as const,
      confidencePct: confidence(BILL_CONFIDENCE.base.late_fee, bill, evidenceOf(bill, [line])),
      lineIds: [line.id],
      noteIds: [],
      facts: { cents: cap(line.amountCents) },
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
export function unplacedFeeCount(bill: Pick<RuleBill, "lines">): number {
  const fees = bill.lines.filter(
    (l) => !l.isSubtotal && l.chargeClass === "unlisted_fee" && l.amountCents > 0,
  );
  if (fees.length === 0) return 0;
  return feeSums(bill, fees).real ? 1 : 0;
}

const inWindow = (date: string, today: string, days: number) =>
  date >= today && date <= addDays(today, days);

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
            per: "month",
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
  if (!earlier || !isComplete(bill) || !isComplete(earlier)) return [];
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
      per: "month",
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
const periodDays = (line: RuleLine) =>
  line.periodStart && line.periodEnd ? daysBetween(line.periodStart, line.periodEnd) + 1 : null;
// Two periods of the same length: the same number of days, or both a whole month (a bill's month is 28
// to 31 days long, so Oct 18 to Nov 17 and Nov 18 to Dec 17 are both one month). A part month against a
// whole one is not.
const wholeMonth = (days: number) => days >= WHOLE_MONTH_DAYS.min && days <= WHOLE_MONTH_DAYS.max;
const sameLength = (a: number, b: number) => a === b || (wholeMonth(a) && wholeMonth(b));

// What a bill says a line is for, to be the same on both bills: its service, as printed.
function serviceOf(bill: RuleBill, line: RuleLine): RuleService | null | undefined {
  if (line.servicePosition === null) return null;
  return bill.services.find((s) => s.position === line.servicePosition);
}
const sameService = (a: RuleService, b: RuleService) =>
  a.kind === b.kind &&
  tokens(a.name ?? "").join(" ") === tokens(b.name ?? "").join(" ") &&
  a.speedDownMbps === b.speedDownMbps &&
  a.speedUpMbps === b.speedUpMbps &&
  a.lineCount === b.lineCount;

// A recurring charge that is higher than on the bill before: by at least PRICE_ROSE_MIN_CENTS and
// PRICE_ROSE_MIN_PERCENT. Both readings must be complete. The two lines must have the same label as
// words (a blank or short one never matches), exactly one such line on each bill, and a printed period
// of the same length on both (a part month against a whole one is not a rise). When either bill lists
// services, both lines must be tied to one, and it must be the same service with the same printed
// speed and number of lines: a change to what is bought is not a change of price.
export function priceRose(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  if (!earlier || !isComplete(bill) || !isComplete(earlier)) return [];
  const recurring = (b: RuleBill) =>
    charges(b).filter((l) => RECURRING.includes(l.chargeClass) && l.amountCents > 0 && hasLabel(l));
  const before = recurring(earlier);
  const now = recurring(bill);
  const out: Finding[] = [];
  for (const line of now) {
    const same = (l: RuleLine) => key(l) === key(line);
    const old = before.filter(same);
    if (old.length !== 1 || now.filter(same).length !== 1) continue;
    const [was] = old;
    const [a, b] = [periodDays(line), periodDays(was)];
    if (a === null || b === null || !sameLength(a, b)) continue;
    if (bill.services.length > 0 || earlier.services.length > 0) {
      const [mine, theirs] = [serviceOf(bill, line), serviceOf(earlier, was)];
      if (!mine || !theirs || !sameService(mine, theirs)) continue;
    }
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
        { quoteLevel: was.quoteLevel, checkLevel: earlier.checkLevel },
      ]),
      lineIds: [line.id, was.id],
      noteIds: [],
      facts: {
        fromCents: cap(was.amountCents),
        toCents: cap(line.amountCents),
        cents: cap(rise),
        earlierBillDate: earlier.billDate,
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

// The same charge twice on one bill, only when both lines are explicitly tied to the same service and
// that service is not a count of seats or lines; or a one-time charge repeated on the bill just before.
// Both readings must be complete (the reader copying one printed row twice is caught in validate.ts).
export function duplicateCharges(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  if (!isComplete(bill)) return [];
  const out: Finding[] = [];
  const groups = new Map<string, RuleLine[]>();
  for (const line of charges(bill)) {
    if (line.amountCents < DUPLICATE_MIN_CENTS || NOT_DUPLICATED.includes(line.chargeClass))
      continue;
    if (!hasLabel(line) || line.servicePosition === null) continue;
    const service = bill.services.find((s) => s.position === line.servicePosition);
    if (!service || isCounted(service)) continue;
    const id = [
      key(line),
      line.amountCents,
      line.periodStart,
      line.periodEnd,
      service.position,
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
  if (
    earlier &&
    isComplete(earlier) &&
    daysBetween(earlier.billDate, bill.billDate) <= REPEAT_WITHIN_DAYS
  ) {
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

export type BillFindings = {
  // Shown: at least BILL_CONFIDENCE.showMin sure, most sure first.
  findings: Finding[];
  // Found but not shown (too unsure), or something Jane could not place (a fee under a "fees" heading that
  // the provider's list does not name): the report says it could not tell, and does not say "nothing".
  hidden: number;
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
  if (bill.status !== "read") return { findings: [], hidden: 0 };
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
  return {
    findings: shown.sort(order),
    hidden: all.length - shown.length + unplacedFeeCount(bill),
  };
}

// The findings of every bill in a set: bills are grouped by account, and each is held against the
// latest bill of its account that is strictly earlier (a bill uploaded twice is never its own
// "earlier"). A bill with no account hash has nothing to be compared with.
export function buildFindings(bills: RuleBill[], today: string): Map<string, BillFindings> {
  const result = new Map<string, BillFindings>();
  for (const bill of bills) {
    const earlier =
      bill.accountHash === null
        ? undefined
        : bills
            .filter(
              (other) =>
                other.accountHash === bill.accountHash &&
                other.status === "read" &&
                other.billDate < bill.billDate,
            )
            .sort((a, b) => b.billDate.localeCompare(a.billDate))[0];
    result.set(bill.id, findingsFor(bill, earlier, today));
  }
  return result;
}

import {
  BILL_CONFIDENCE,
  COMPANY_FEE_MIN_CENTS,
  COMPANY_FEE_MIN_PERCENT,
  CONTRACT_ENDING_DAYS,
  DUPLICATE_MIN_CENTS,
  PRICE_ROSE_MIN_CENTS,
  PRICE_ROSE_MIN_PERCENT,
  PROMO_ENDING_DAYS,
  REPEAT_WITHIN_DAYS,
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
import { squash } from "./text";

// What a bill shows that may be worth a look, worked out by pure functions of the rows the checks
// kept: no model, no outside number, no "what others pay". Each rule says what it found and how much
// of the checking behind it passed; none says what to do about it. Nothing here reads the clock:
// `today` is the person's own day, "YYYY-MM-DD" (src/lib/today.ts).
//
// Only a bill whose reading passed every check (`read`) is looked at, and only against earlier bills
// of the same account that passed too. A reading that could not be checked (`needs_review`) makes no
// findings: the likeliest reason its lines don't add up is a line the reader left out, which no
// finding should be built on.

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
export type RuleBill = {
  id: string;
  billDate: string;
  accountHash: string | null;
  status: BillStatus;
  checkLevel: CheckLevel;
  // Whether the lines could be held to a total the bill states.
  sumChecked: boolean;
  contractEndDate: string | null;
  serviceCount: number;
  lines: RuleLine[];
  notes: RuleNote[];
};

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

type Evidence = { quoteLevel: QuoteLevel | null; checkLevel: CheckLevel };

// How sure, in percent: the rule's own starting value, less what could not be checked.
export function confidence(base: number, bill: RuleBill, evidence: Evidence[]): number {
  const C = BILL_CONFIDENCE;
  let pct = base;
  if (!bill.sumChecked) pct -= C.noTotal;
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

const charges = (bill: RuleBill) => bill.lines.filter((l) => !l.isSubtotal);
const key = (line: RuleLine) => squash(line.description);

// ---------------------------------------------------------------------------------------------

// A late fee on the bill.
export function lateFees(bill: RuleBill): Finding[] {
  return charges(bill)
    .filter((l) => l.chargeClass === "late_fee" && l.amountCents > 0)
    .map((line) => ({
      code: "late_fee" as const,
      kind: "check" as const,
      amountCents: line.amountCents,
      per: "once" as const,
      confidencePct: confidence(BILL_CONFIDENCE.base.late_fee, bill, evidenceOf(bill, [line])),
      lineIds: [line.id],
      noteIds: [],
      facts: { cents: line.amountCents },
    }));
}

// Fees the company sets itself (not taxes, not required by a government), when they are a real part
// of the bill: at least COMPANY_FEE_MIN_CENTS and COMPANY_FEE_MIN_PERCENT of the charges before tax.
export function companyFees(bill: RuleBill): Finding[] {
  const fees = charges(bill).filter((l) => l.chargeClass === "company_fee" && l.amountCents > 0);
  if (fees.length === 0) return [];
  const total = fees.reduce((sum, l) => sum + l.amountCents, 0);
  const beforeTax = charges(bill)
    .filter((l) => l.amountCents > 0 && l.chargeClass !== "tax" && l.chargeClass !== "pass_through")
    .reduce((sum, l) => sum + l.amountCents, 0);
  if (total < COMPANY_FEE_MIN_CENTS) return [];
  if (total * 100 < COMPANY_FEE_MIN_PERCENT * beforeTax) return [];
  const base = fees.some((l) => l.classSource !== "label_list")
    ? BILL_CONFIDENCE.base.company_fee_heading
    : fees.every((l) => l.pageRead === true)
      ? BILL_CONFIDENCE.base.company_fee_listed
      : BILL_CONFIDENCE.base.company_fee_listed_unread;
  return [
    {
      code: "company_fee",
      kind: "check",
      amountCents: total,
      per: "month",
      confidencePct: confidence(base, bill, evidenceOf(bill, fees)),
      lineIds: fees.map((l) => l.id),
      noteIds: [],
      facts: {
        cents: total,
        beforeTaxCents: beforeTax,
        feeCount: fees.length,
        // Tenths of a percent, so a share is whole numbers like everything else in facts.
        shareTenths: Math.round((total * 1000) / Math.max(beforeTax, 1)),
      },
    },
  ];
}

const inWindow = (date: string, today: string, days: number) =>
  date >= today && date <= addDays(today, days);

// A promotion the bill says ends within PROMO_ENDING_DAYS. If the sentence is tied to the discount
// line it sits beside, the finding says what that discount is worth a month; otherwise only the date.
export function promoEnding(bill: RuleBill, today: string): Finding[] {
  // One finding a date: a sentence tied to its discount line says more than one that is not, so it
  // wins when the bill says the same date twice.
  const found = new Map<string, Finding>();
  for (const note of bill.notes) {
    if (note.kind !== "promo_end" || !note.onDate) continue;
    if (!inWindow(note.onDate, today, PROMO_ENDING_DAYS)) continue;
    const line =
      note.linePosition === null
        ? undefined
        : charges(bill).find((l) => l.position === note.linePosition && l.amountCents < 0);
    if (found.has(note.onDate) && !(line && found.get(note.onDate)?.amountCents === 0)) continue;
    found.set(
      note.onDate,
      line
        ? {
            code: "promo_ending",
            kind: "cost_ahead",
            amountCents: -line.amountCents,
            per: "month",
            confidencePct: confidence(
              BILL_CONFIDENCE.base.promo_ending,
              bill,
              evidenceOf(bill, [line, note]),
            ),
            lineIds: [line.id],
            noteIds: [note.id],
            facts: { cents: -line.amountCents, date: note.onDate },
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

// A discount that was on the bill before and is not on this one, after a promotion's stated end date.
export function promoExpired(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  if (!earlier) return [];
  const now = new Set(charges(bill).map(key));
  const out: Finding[] = [];
  for (const old of charges(earlier)) {
    if (old.chargeClass !== "discount" || old.amountCents >= 0) continue;
    if (now.has(key(old))) continue;
    const ended = [...earlier.notes, ...bill.notes].find(
      (n) => n.kind === "promo_end" && n.onDate !== null && n.onDate <= bill.billDate,
    );
    if (!ended) continue;
    out.push({
      code: "promo_expired",
      kind: "cost_ahead",
      amountCents: -old.amountCents,
      per: "month",
      confidencePct: confidence(BILL_CONFIDENCE.base.promo_expired, bill, [
        ...evidenceOf(bill, [{ quoteLevel: ended.quoteLevel }]),
        { quoteLevel: old.quoteLevel, checkLevel: earlier.checkLevel },
      ]),
      lineIds: [old.id],
      noteIds: [ended.id],
      facts: {
        cents: -old.amountCents,
        date: ended.onDate ?? "",
        earlierBillDate: earlier.billDate,
      },
    });
  }
  return out;
}

const RECURRING: ChargeClass[] = ["recurring", "equipment"];
const days = (line: RuleLine) =>
  line.periodStart && line.periodEnd ? daysBetween(line.periodStart, line.periodEnd) + 1 : null;

// A recurring charge that is higher than on the bill before: by at least PRICE_ROSE_MIN_CENTS and
// PRICE_ROSE_MIN_PERCENT. Matched by the line's own label, and only where each bill has exactly one
// such line; a changed label is not matched (no finding, rather than a guess), and neither is a line
// for a part month.
export function priceRose(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  if (!earlier) return [];
  const recurring = (b: RuleBill) =>
    charges(b).filter((l) => RECURRING.includes(l.chargeClass) && l.amountCents > 0);
  const before = recurring(earlier);
  const now = recurring(bill);
  const out: Finding[] = [];
  for (const line of now) {
    const same = (l: RuleLine) => key(l) === key(line);
    const old = before.filter(same);
    if (old.length !== 1 || now.filter(same).length !== 1) continue;
    const [was] = old;
    const [a, b] = [days(line), days(was)];
    if (a !== null && b !== null && Math.abs(a - b) > 2) continue;
    const rise = line.amountCents - was.amountCents;
    if (rise < PRICE_ROSE_MIN_CENTS) continue;
    if (rise * 100 < PRICE_ROSE_MIN_PERCENT * was.amountCents) continue;
    out.push({
      code: "price_rose",
      kind: "check",
      amountCents: rise,
      per: "month",
      confidencePct: confidence(BILL_CONFIDENCE.base.price_rose, bill, [
        ...evidenceOf(bill, [line]),
        { quoteLevel: was.quoteLevel, checkLevel: earlier.checkLevel },
      ]),
      lineIds: [line.id, was.id],
      noteIds: [],
      facts: {
        fromCents: was.amountCents,
        toCents: line.amountCents,
        cents: rise,
        earlierBillDate: earlier.billDate,
      },
    });
  }
  return out;
}

const NOT_DUPLICATED: ChargeClass[] = ["tax", "pass_through", "payment", "discount", "credit"];

// The same charge twice. On one bill, only when both lines are for the same known service, or the bill
// has exactly one service: ten identical seat lines with no link to a service are ten seats, not
// ten mistakes. Across bills, only a one-time charge that is on the bill just before too.
export function duplicateCharges(bill: RuleBill, earlier: RuleBill | undefined): Finding[] {
  const out: Finding[] = [];
  const groups = new Map<string, RuleLine[]>();
  for (const line of charges(bill)) {
    if (line.amountCents < DUPLICATE_MIN_CENTS || NOT_DUPLICATED.includes(line.chargeClass))
      continue;
    const service = line.servicePosition ?? (bill.serviceCount === 1 ? 0 : null);
    if (service === null) continue;
    const id = [key(line), line.amountCents, line.periodStart, line.periodEnd, service].join("|");
    groups.set(id, [...(groups.get(id) ?? []), line]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [first] = group;
    out.push({
      code: "duplicate_charge",
      kind: "check",
      amountCents: first.amountCents * (group.length - 1),
      per: "once",
      confidencePct: confidence(
        BILL_CONFIDENCE.base.duplicate_charge,
        bill,
        evidenceOf(bill, group),
      ),
      lineIds: group.map((l) => l.id),
      noteIds: [],
      facts: { cents: first.amountCents, count: group.length },
    });
  }
  if (earlier && daysBetween(earlier.billDate, bill.billDate) <= REPEAT_WITHIN_DAYS) {
    for (const line of charges(bill)) {
      if (line.chargeClass !== "one_time" || line.amountCents < DUPLICATE_MIN_CENTS) continue;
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
        amountCents: line.amountCents,
        per: "once",
        confidencePct: confidence(BILL_CONFIDENCE.base.duplicate_charge_repeat, bill, [
          ...evidenceOf(bill, [line]),
          { quoteLevel: twin.quoteLevel, checkLevel: earlier.checkLevel },
        ]),
        lineIds: [line.id, twin.id],
        noteIds: [],
        facts: { cents: line.amountCents, earlierBillDate: earlier.billDate },
      });
    }
  }
  return out;
}

// An agreement the bill says ends within CONTRACT_ENDING_DAYS: in a sentence about it, or in the
// bill's header. Rare on a bill, so most reports say they could not look.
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
  const header = bill.contractEndDate;
  if (header && inWindow(header, today, CONTRACT_ENDING_DAYS) && !dates.has(header)) {
    dates.set(header, []);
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
  // Found, but not sure enough to show.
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
  return { findings: shown.sort(order), hidden: all.length - shown.length };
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

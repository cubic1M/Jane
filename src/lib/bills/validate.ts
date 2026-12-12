import {
  BILL_DATE_YEARS_BACK,
  BILL_MAX_LINES,
  BILL_MAX_PAGES,
  CONTRACT_END_YEARS,
  DUE_DAYS_AFTER_BILL,
  INT4_MAX,
  MIN_LABEL_CHARS,
  NOTE_KINDS,
  PERIOD_DAYS,
  SERVICE_KINDS,
  SUM_TOLERANCE_CENTS,
  type CheckLevel,
  type NoteKind,
  type QuoteLevel,
  type ServiceKind,
} from "@/config/bills";
import { addDays, addMonths, daysBetween } from "@/lib/dates";
import { normalizeAccount } from "./account";
import { parseAmountCents } from "./money";
import type { PdfText } from "./pdf-text";
import { dateOfSentence, periodOfLine } from "./printed-dates";
import {
  amountInFile,
  checkQuote,
  dayInFile,
  headingInFile,
  moneyIn,
  numberInFile,
  printedRows,
  printedRowTexts,
  type QuoteResult,
} from "./quotes";
import type { ReaderAnswer } from "./schema";
import { tokens } from "./text";
import { resolveVendor } from "./vendor";

// What the reader copied, checked by plain code. It never takes the reader's word: amounts must parse,
// dates must be real days in a sane range, every quote must be found in the PDF's text, and the lines
// must add up to the total the bill states. A reading that fails a check is `needs_review`: it is
// shown with what could not be checked and makes no findings. Pure: today is passed in ("YYYY-MM-DD",
// the person's own day, src/lib/today.ts), and nothing is read from outside.

export type ValidatedLine = {
  // The reader's own index, so the indexes a service or a note holds still point at it.
  position: number;
  page: number;
  sectionHeading: string;
  description: string;
  quote: string;
  amountCents: number;
  isSubtotal: boolean;
  periodStart: string | null;
  periodEnd: string | null;
  servicePosition: number | null;
  quoteLevel: QuoteLevel | null;
};
export type ValidatedService = {
  position: number;
  page: number;
  quote: string;
  kind: ServiceKind;
  name: string | null;
  speedDownMbps: number | null;
  speedUpMbps: number | null;
  lineCount: number | null;
  phoneNumber: string | null;
  equipment: string | null;
  serviceAddress: string | null;
  quoteLevel: QuoteLevel | null;
};
export type ValidatedNote = {
  position: number;
  page: number;
  quote: string;
  linePosition: number | null;
  kind: NoteKind;
  onDate: string | null;
  quoteLevel: QuoteLevel | null;
};

export type Reason =
  | "not_a_bill"
  | "too_long"
  | "quote_missing"
  | "sum_mismatch"
  | "unreadable_amounts"
  | "dropped_lines"
  | "unreadable_total"
  | "total_not_found"
  | "copied_twice"
  | "amount_too_large"
  | "no_bill_date"
  | "bill_date_not_found";

export type Validated = {
  // `read`: every check that could be made passed. `needs_review`: something failed. `failed`: not a
  // bill Jane can use at all.
  status: "read" | "needs_review" | "failed";
  // The first thing that went wrong (the others are in `reasons`).
  reason: Reason | null;
  reasons: Reason[];
  checkLevel: CheckLevel;
  pageCount: number;
  vendorKey: string | null;
  vendorNameOnBill: string | null;
  // The number with dashes and spaces dropped, for hashing by the caller; never stored.
  account: { normalized: string; last4: string } | null;
  invoiceNumber: string | null;
  billDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  dueDate: string | null;
  contractEndDate: string | null;
  previousBalanceCents: number | null;
  paymentsCents: number | null;
  newChargesCents: number | null;
  totalDueCents: number | null;
  lines: ValidatedLine[];
  services: ValidatedService[];
  notes: ValidatedNote[];
  // Whether the lines could be held against a stated total, and what they added to.
  sumChecked: boolean;
  // Whether the total it was held against is itself printed in the file's text (a PDF with a text layer
  // only): a total the reader invented is not there. A reading is complete only when both are true.
  totalInFile: boolean;
  sumCents: number;
  // previous - payments + new = total, when all four are stated (and, for a PDF with a text layer, printed
  // in the file); null when they are not.
  statementAddsUp: boolean | null;
  dropped: { amounts: number; dates: number; rows: number };
};

// A real calendar day as "YYYY-MM-DD", or null.
export function parseDay(raw: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? raw.trim()
    : null;
}

const PAYMENT = /\b(payments?|pmt|thank you)\b/i;
const NOT_A_PAYMENT =
  /\b(discount|credit|promo|promotion|offer|bundle|waive[dr]?|waiver|reversal|reversed|adjustment)\b/i;

// A payment received, shown on a bill as a negative line: it is not a charge and is not summed.
export const isPayment = (description: string, heading: string, cents: number): boolean =>
  cents < 0 && PAYMENT.test(`${description} ${heading}`) && !NOT_A_PAYMENT.test(description);

const failed = (reason: Reason, checkLevel: CheckLevel, pageCount: number): Validated => ({
  status: "failed",
  reason,
  reasons: [reason],
  checkLevel,
  pageCount,
  vendorKey: null,
  vendorNameOnBill: null,
  account: null,
  invoiceNumber: null,
  billDate: null,
  periodStart: null,
  periodEnd: null,
  dueDate: null,
  contractEndDate: null,
  previousBalanceCents: null,
  paymentsCents: null,
  newChargesCents: null,
  totalDueCents: null,
  lines: [],
  services: [],
  notes: [],
  sumChecked: false,
  totalInFile: false,
  sumCents: 0,
  statementAddsUp: null,
  dropped: { amounts: 0, dates: 0, rows: 0 },
});

export type ValidateInput = {
  answer: ReaderAnswer;
  // The PDF's text, or null for a picture.
  pdf: PdfText | null;
  contentType: string;
  // The person's own day, "YYYY-MM-DD".
  today: string;
};

// A sentence about a promotion is tied to a discount line only if the sentence itself says which. It does
// when it prints the line's amount; or shares at least two of the label's words (and at least half of them);
// or shares the one distinctive word the label has ("promotional") and no other credit on the bill shares
// one with it. Words match by their first five letters, so "promo" and "promotional" are one. A sentence
// that only says "discount" or "price" fits any discount on the bill, and ties to none. The reader's own
// pointer is not enough.
const FILLER = new Set([
  "the",
  "a",
  "an",
  "of",
  "for",
  "on",
  "to",
  "and",
  "or",
  "with",
  "your",
  "per",
]);
const GENERIC = new Set([
  "discount",
  "discounts",
  "credit",
  "credits",
  "offer",
  "offers",
  "price",
  "prices",
  "pricing",
  "rate",
  "rates",
  "monthly",
  "month",
  "service",
  "services",
  "charge",
  "charges",
  "fee",
  "fees",
  "bill",
  "new",
  "customer",
  "off",
  "ends",
  "end",
  "ending",
  "expires",
]);
const sameStem = (a: string, b: string) =>
  a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));
const labelWords = (line: ValidatedLine) =>
  tokens(line.description).filter((word) => !FILLER.has(word));

function sentenceNamesLine(
  sentence: string,
  line: ValidatedLine,
  credits: ValidatedLine[],
): boolean {
  if (moneyIn(sentence).some((m) => m.cents === Math.abs(line.amountCents))) return true;
  const label = labelWords(line);
  if (label.join("").length < MIN_LABEL_CHARS) return false;
  const words = tokens(sentence);
  const shared = (list: string[]) => list.filter((w) => words.some((s) => sameStem(w, s)));
  const all = shared(label);
  if (all.length >= 2 && all.length * 2 >= label.length) return true;
  const specific = shared(label.filter((w) => !GENERIC.has(w) && !/^\d+$/.test(w)));
  if (specific.length !== 1) return false;
  return !credits.some(
    (other) =>
      other.position !== line.position &&
      shared(labelWords(other).filter((w) => !GENERIC.has(w) && !/^\d+$/.test(w))).length > 0,
  );
}

const levelOf = (result: QuoteResult): QuoteLevel | null =>
  result === "unchecked" ? null : result;

const plausible = (value: number, max: number): number | null =>
  value >= 1 && value <= max ? value : null;

export function validateReading({ answer, pdf, contentType, today }: ValidateInput): Validated {
  const isPdf = contentType === "application/pdf";
  const checkLevel: CheckLevel = !isPdf ? "image" : pdf?.kind === "text" ? "text_checked" : "scan";
  const pagesOfFile = pdf && pdf.kind !== "unreadable" ? pdf.pageCount : null;
  const stated = answer.isBill ? answer.header.pageCount : -1;
  const pageCount = pagesOfFile ?? (isPdf ? Math.max(stated, 0) : 1);

  if (!answer.isBill) return failed("not_a_bill", checkLevel, pageCount);
  if (pageCount > BILL_MAX_PAGES || answer.lines.length > BILL_MAX_LINES) {
    return failed("too_long", checkLevel, pageCount);
  }

  const dropped = { amounts: 0, dates: 0, rows: 0 };
  const day = (raw: string): string | null => {
    if (raw === "") return null;
    const parsed = parseDay(raw);
    if (!parsed) dropped.dates += 1;
    return parsed;
  };
  // A header amount the reader wrote that does not parse is not just left out: it is a reason.
  const unreadableHeader: string[] = [];
  const money = (raw: string, name = ""): number | null => {
    if (raw === "") return null;
    const cents = parseAmountCents(raw);
    if (cents === null && name) unreadableHeader.push(name);
    return cents;
  };
  const pageOk = (page: number) => page >= 1 && (pageCount === 0 || page <= pageCount);
  const header = answer.header;

  // Dates: each must be a real day in a sane range, or it is dropped.
  const within = (value: string | null, from: string, to: string) => {
    if (value === null) return null;
    if (value < from || value > to) {
      dropped.dates += 1;
      return null;
    }
    return value;
  };
  // The header's own values are held against the file's text as lines are: one the reader wrote that is
  // not printed there is not used (a bill date orders the bills, an account number groups them).
  const billDateRead = within(
    day(header.billDate),
    addMonths(today, -12 * BILL_DATE_YEARS_BACK),
    addDays(today, 1),
  );
  const billDateNotFound = billDateRead !== null && dayInFile(pdf, billDateRead) === false;
  const billDate = billDateNotFound ? null : billDateRead;
  let periodStart = day(header.periodStart);
  let periodEnd = day(header.periodEnd);
  if (periodStart && periodEnd) {
    const length = daysBetween(periodStart, periodEnd) + 1;
    if (
      length < PERIOD_DAYS.min ||
      length > PERIOD_DAYS.max ||
      dayInFile(pdf, periodStart) === false ||
      dayInFile(pdf, periodEnd) === false
    ) {
      dropped.dates += 1;
      periodStart = periodEnd = null;
    }
  }
  const dueRaw = day(header.dueDate);
  const dueInRange =
    dueRaw && billDate
      ? within(
          dueRaw,
          addDays(billDate, DUE_DAYS_AFTER_BILL.min),
          addDays(billDate, DUE_DAYS_AFTER_BILL.max),
        )
      : dueRaw;
  const dueDate = dueInRange && dayInFile(pdf, dueInRange) === false ? null : dueInRange;
  if (dueInRange && !dueDate) dropped.dates += 1;
  const contractRaw = within(
    day(header.contractEndDate),
    addMonths(today, -12 * CONTRACT_END_YEARS.back),
    addMonths(today, 12 * CONTRACT_END_YEARS.ahead),
  );

  // Lines. One the checks can't keep is counted: a bill that loses a line is not used unless what is
  // left still adds up to the total the bill states.
  const lines: ValidatedLine[] = [];
  let droppedLines = 0;
  answer.lines.forEach((line, position) => {
    const cents = parseAmountCents(line.amount);
    if (cents === null) {
      dropped.amounts += 1;
      droppedLines += 1;
      return;
    }
    if (!pageOk(line.page)) {
      dropped.rows += 1;
      droppedLines += 1;
      return;
    }
    // The period a line prints for itself is read from the file's own row for it: the reader's copy is not
    // a date source, so a picture or a scan (no row to read) gives none.
    const label = line.description || line.quote;
    const periods = printedRowTexts(pdf, { page: line.page, label, cents, quote: line.quote }).map(
      (row) => periodOfLine(row, billDate),
    );
    const [first] = periods;
    const period =
      first && periods.every((p) => p?.start === first.start && p.end === first.end) ? first : null;
    lines.push({
      position,
      page: line.page,
      // A heading drives what a line is called (a fee, a tax, one-time): only one printed in the file does.
      sectionHeading:
        headingInFile(pdf, line.page, line.sectionHeading) === false ? "" : line.sectionHeading,
      description: line.description,
      quote: line.quote,
      amountCents: cents,
      isSubtotal: line.isSubtotal,
      periodStart: period?.start ?? null,
      periodEnd: period?.end ?? null,
      servicePosition:
        line.serviceIndex >= 0 && line.serviceIndex < answer.services.length
          ? line.serviceIndex
          : null,
      quoteLevel: levelOf(checkQuote(pdf, { page: line.page, label, cents, quote: line.quote })),
    });
  });
  const kept = new Set(lines.map((l) => l.position));

  const services: ValidatedService[] = [];
  answer.services.forEach((service, position) => {
    if (!pageOk(service.page)) {
      dropped.rows += 1;
      return;
    }
    services.push({
      position,
      page: service.page,
      quote: service.quote,
      kind: (SERVICE_KINDS as readonly string[]).includes(service.kind)
        ? (service.kind as ServiceKind)
        : "other",
      name: service.name || null,
      speedDownMbps: plausible(service.speedDownMbps, 1_000_000),
      speedUpMbps: plausible(service.speedUpMbps, 1_000_000),
      lineCount: plausible(service.lineCount, 100_000),
      phoneNumber: service.phoneNumber || null,
      equipment: service.equipment || null,
      serviceAddress: service.serviceAddress || null,
      quoteLevel: levelOf(
        checkQuote(pdf, { page: service.page, label: service.quote, cents: null }),
      ),
    });
  });

  const linkedLine = (note: { lineIndex: number; quote: string }): number | null => {
    const line = lines.find((l) => l.position === note.lineIndex);
    const credits = lines.filter(
      (l) => l.amountCents < 0 && !isPayment(l.description, l.sectionHeading, l.amountCents),
    );
    return line && sentenceNamesLine(note.quote, line, credits) ? line.position : null;
  };
  const notes: ValidatedNote[] = [];
  answer.notes.forEach((note, position) => {
    if (!pageOk(note.page)) {
      dropped.rows += 1;
      return;
    }
    const quoteLevel = levelOf(
      checkQuote(pdf, { page: note.page, label: note.quote, cents: null }),
    );
    notes.push({
      position,
      page: note.page,
      quote: note.quote,
      linePosition: linkedLine(note),
      kind: (NOTE_KINDS as readonly string[]).includes(note.kind)
        ? (note.kind as NoteKind)
        : "other",
      // A date drives a finding only if code finds the same one date, with its year, in the sentence
      // itself, and the sentence is in the file. A range, two dates or "3/15" give none.
      onDate: quoteLevel === "missing" ? null : dateOfSentence(note.quote, parseDay(note.date)),
      quoteLevel,
    });
  });
  // The header's contract date counts only when a sentence in the file says it.
  const contractEndDate =
    contractRaw && notes.some((n) => n.onDate === contractRaw) ? contractRaw : null;

  // The header's amounts: one that is not printed in the file, with either sign, is not used.
  const printedAnySign = (cents: number | null): number | null =>
    cents !== null && amountInFile(pdf, cents) === false && amountInFile(pdf, -cents) === false
      ? null
      : cents;
  const previous = printedAnySign(money(header.previousBalance, "previous"));
  const payments = printedAnySign(money(header.payments, "payments"));
  const newCharges = money(header.newCharges, "new");
  const totalDue = printedAnySign(money(header.totalDue, "total"));
  const account = (() => {
    const read = normalizeAccount(header.accountNumber);
    return read && numberInFile(pdf, read.normalized) === false ? null : read;
  })();
  const invoiceNumber =
    header.invoiceNumber && numberInFile(pdf, header.invoiceNumber) !== false
      ? header.invoiceNumber
      : null;

  // Do the lines add up to the new charges the bill states? Subtotals restate what is already in the
  // lines and payments are not charges, so neither is summed.
  const charges = lines.filter(
    (l) => !l.isSubtotal && !isPayment(l.description, l.sectionHeading, l.amountCents),
  );
  const sumCents = charges.reduce((sum, l) => sum + l.amountCents, 0);
  const sumChecked = newCharges !== null && charges.length > 0;
  const sumFails = sumChecked && Math.abs(sumCents - newCharges) > SUM_TOLERANCE_CENTS;

  const statementAddsUp =
    previous !== null && payments !== null && newCharges !== null && totalDue !== null
      ? Math.abs(previous - Math.abs(payments) + newCharges - totalDue) <= SUM_TOLERANCE_CENTS
      : null;

  // The stated total must be in the file: a total the reader made up would let a missing line pass.
  const totalPrinted = newCharges === null ? null : amountInFile(pdf, newCharges);
  const totalInFile = checkLevel === "text_checked" && totalPrinted === true && sumChecked;

  // The reader copied one printed line twice: a line is as many charges as it is printed.
  const copies = new Map<string, number>();
  const keyOf = (l: ValidatedLine) =>
    `${l.page}|${tokens(l.description || l.quote).join(" ")}|${l.amountCents}`;
  for (const l of lines) copies.set(keyOf(l), (copies.get(keyOf(l)) ?? 0) + 1);
  const copiedTwice = [...new Map(lines.map((l) => [keyOf(l), l])).values()].some((l) => {
    const times = copies.get(keyOf(l)) ?? 0;
    if (times < 2) return false;
    const printed = printedRows(pdf, {
      page: l.page,
      label: l.description || l.quote,
      cents: l.amountCents,
      quote: l.quote,
    });
    return printed !== null && times > printed;
  });

  const reasons: Reason[] = [];
  const quoted = [...lines, ...services, ...notes];
  if (quoted.some((row) => row.quoteLevel === "missing")) reasons.push("quote_missing");
  if (copiedTwice) reasons.push("copied_twice");
  if (sumFails) reasons.push("sum_mismatch");
  if (checkLevel === "text_checked" && totalPrinted === false) reasons.push("total_not_found");
  // A line the checks dropped: only a stated total that the rest still adds up to excuses it.
  if (droppedLines > 0 && !(sumChecked && !sumFails)) reasons.push("dropped_lines");
  if (unreadableHeader.includes("new") || unreadableHeader.includes("total")) {
    reasons.push("unreadable_total");
  }
  // A sum that could not be held in a whole-number column is not a bill to trust.
  const biggest = Math.max(Math.abs(sumCents), ...lines.map((l) => Math.abs(l.amountCents)));
  if (biggest > INT4_MAX) reasons.push("amount_too_large");
  if (billDateNotFound) reasons.push("bill_date_not_found");
  else if (!billDate) reasons.push("no_bill_date");
  if (charges.length === 0) reasons.push("not_a_bill");

  if (charges.length === 0) return failed("not_a_bill", checkLevel, pageCount);

  const vendor = resolveVendor(header.vendorName);
  return {
    status: reasons.length === 0 ? "read" : "needs_review",
    reason: reasons[0] ?? null,
    reasons,
    checkLevel,
    pageCount,
    vendorKey: header.vendorName ? (vendor?.key ?? "other") : null,
    vendorNameOnBill: header.vendorName || null,
    account,
    invoiceNumber,
    billDate,
    periodStart,
    periodEnd,
    dueDate,
    contractEndDate,
    previousBalanceCents: previous,
    paymentsCents: payments,
    newChargesCents: newCharges,
    totalDueCents: totalDue,
    lines,
    services,
    notes,
    sumChecked,
    totalInFile,
    sumCents,
    statementAddsUp,
    dropped,
  };
}

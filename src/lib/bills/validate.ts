import {
  BILL_DATE_YEARS_BACK,
  BILL_MAX_LINES,
  BILL_MAX_PAGES,
  CONTRACT_END_YEARS,
  DUE_DAYS_AFTER_BILL,
  MAX_DROPPED_AMOUNTS,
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
import { checkQuote, type QuoteResult } from "./quotes";
import type { ReaderAnswer } from "./schema";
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
  | "no_bill_date";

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
  sumCents: number;
  // previous - payments + new = total, when all four are stated; null when they are not.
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
const NOT_A_PAYMENT = /\b(discount|credit|promo|promotion|offer|bundle)\b/i;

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
  const money = (raw: string): number | null => (raw === "" ? null : parseAmountCents(raw));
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
  const billDate = within(
    day(header.billDate),
    addMonths(today, -12 * BILL_DATE_YEARS_BACK),
    addDays(today, 1),
  );
  let periodStart = day(header.periodStart);
  let periodEnd = day(header.periodEnd);
  if (periodStart && periodEnd) {
    const length = daysBetween(periodStart, periodEnd) + 1;
    if (length < PERIOD_DAYS.min || length > PERIOD_DAYS.max) {
      dropped.dates += 1;
      periodStart = periodEnd = null;
    }
  }
  const dueRaw = day(header.dueDate);
  const dueDate =
    dueRaw && billDate
      ? within(
          dueRaw,
          addDays(billDate, DUE_DAYS_AFTER_BILL.min),
          addDays(billDate, DUE_DAYS_AFTER_BILL.max),
        )
      : dueRaw;
  const contractEndDate = within(
    day(header.contractEndDate),
    addMonths(today, -12 * CONTRACT_END_YEARS.back),
    addMonths(today, 12 * CONTRACT_END_YEARS.ahead),
  );

  // Lines.
  const lines: ValidatedLine[] = [];
  answer.lines.forEach((line, position) => {
    const cents = parseAmountCents(line.amount);
    if (cents === null) {
      dropped.amounts += 1;
      return;
    }
    if (!pageOk(line.page)) {
      dropped.rows += 1;
      return;
    }
    const label = line.description || line.quote;
    lines.push({
      position,
      page: line.page,
      sectionHeading: line.sectionHeading,
      description: line.description,
      quote: line.quote,
      amountCents: cents,
      isSubtotal: line.isSubtotal,
      periodStart: day(line.periodStart),
      periodEnd: day(line.periodEnd),
      servicePosition:
        line.serviceIndex >= 0 && line.serviceIndex < answer.services.length
          ? line.serviceIndex
          : null,
      quoteLevel: levelOf(checkQuote(pdf, { page: line.page, label, cents })),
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

  const notes: ValidatedNote[] = [];
  answer.notes.forEach((note, position) => {
    if (!pageOk(note.page)) {
      dropped.rows += 1;
      return;
    }
    notes.push({
      position,
      page: note.page,
      quote: note.quote,
      linePosition: kept.has(note.lineIndex) ? note.lineIndex : null,
      kind: (NOTE_KINDS as readonly string[]).includes(note.kind)
        ? (note.kind as NoteKind)
        : "other",
      onDate: day(note.date),
      quoteLevel: levelOf(checkQuote(pdf, { page: note.page, label: note.quote, cents: null })),
    });
  });

  // The header's amounts.
  const previous = money(header.previousBalance);
  const payments = money(header.payments);
  const newCharges = money(header.newCharges);
  const totalDue = money(header.totalDue);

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

  const reasons: Reason[] = [];
  const quoted = [...lines, ...services, ...notes];
  if (quoted.some((row) => row.quoteLevel === "missing")) reasons.push("quote_missing");
  if (sumFails) reasons.push("sum_mismatch");
  if (dropped.amounts > MAX_DROPPED_AMOUNTS) reasons.push("unreadable_amounts");
  if (!billDate) reasons.push("no_bill_date");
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
    account: normalizeAccount(header.accountNumber),
    invoiceNumber: header.invoiceNumber || null,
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
    sumCents,
    statementAddsUp,
    dropped,
  };
}

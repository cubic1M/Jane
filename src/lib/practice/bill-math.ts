import type { ChargeClass, ClassSource } from "@/config/bills";

// A bill as the practice works with it: the figures and days of what was read, copied as data (no
// file, no reading by an AI). Pure.

export type SnapLine = {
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
  chargeClass: ChargeClass;
  classSource: ClassSource;
};

export type Snapshot = {
  vendorName: string;
  accountLast4: string | null;
  serviceAddress: string | null;
  billDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  dueDate: string | null;
  lines: SnapLine[];
};

// What a month of the service costs on this bill: the recurring charges, equipment, the company's
// own fees and the discounts. Taxes, usage and one-time charges move for other reasons and aren't
// part of the price a vendor can lower.
const MONTHLY: readonly ChargeClass[] = ["recurring", "equipment", "company_fee", "discount"];

export const monthlyPriceOf = (lines: readonly SnapLine[]): number =>
  lines.filter((l) => !l.isSubtotal && MONTHLY.includes(l.chargeClass)).reduce(sum, 0);

function sum(total: number, line: { amountCents: number }): number {
  return total + line.amountCents;
}

const PAPER = /\bpaper\b/i;

// The paper bill fee, when the bill has one: the line and what it costs.
export const paperFeeOf = (lines: readonly SnapLine[]): SnapLine | null =>
  lines.find(
    (l) => !l.isSubtotal && l.chargeClass === "company_fee" && PAPER.test(l.description),
  ) ?? null;

// What a bill charges this month in all, as a bill states it: every charge, not the payments.
export const totalChargesOf = (lines: readonly SnapLine[]): number =>
  lines.filter((l) => !l.isSubtotal && l.chargeClass !== "payment").reduce(sum, 0);

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

// The same day of the month `months` later; a day the month doesn't have becomes its last (Jan 31
// plus a month is Feb 28 or 29), and December goes on to January of the next year.
export function addMonths(day: string, months: number): string {
  const m = DAY.exec(day);
  if (!m) throw new Error(`Not a day: ${day}`);
  const index = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const d = Math.min(Number(m[3]), daysIn(year, month));
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// A day plus whole days.
export function addDays(day: string, days: number): string {
  const m = DAY.exec(day);
  if (!m) throw new Error(`Not a day: ${day}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days))
    .toISOString()
    .slice(0, 10);
}

export const dollars = (cents: number): string =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

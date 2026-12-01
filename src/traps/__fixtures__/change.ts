import type { DetectionInput, DetectionTransaction } from "@/detection/types";
import { addDays } from "@/detection/units";

// Gate 3 (findings gates): the changes the generic tests make to a trap person. Pure.

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_STAMP = /^(\d{4}-\d{2}-\d{2})T(.*)$/;

// A date `months` whole months later (earlier when negative), the day of the month kept, or the
// month's last day when it has no such day.
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const [year, month] = [Math.floor(index / 12), (index % 12) + 1];
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

// Every date in a value (plain days and ISO timestamps, anywhere inside it) moved by whole months.
// A person whose every date moves together is the same person a few months on: a card that was there
// is there again, unless it reads the clock.
export function shiftMonths<T>(value: T, months: number): T {
  if (typeof value === "string") {
    if (ISO_DAY.test(value)) return addMonths(value, months) as T;
    const stamp = ISO_STAMP.exec(value);
    if (stamp) return `${addMonths(stamp[1]!, months)}T${stamp[2]}` as T;
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => shiftMonths(v, months)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, shiftMonths(v, months)]),
    ) as T;
  }
  return value;
}

// Charges at shops nobody's cards are about: one-off purchases, unlike each other and unlike any
// trap's merchant, at the person's own days. They add spending, and nothing that recurs.
const SHOPS = [
  ["ZZ HARDWARE 0101", "Zz Hardware", "GENERAL_MERCHANDISE", 4_317],
  ["ZZ BOOKSHOP 0202", "Zz Bookshop", "GENERAL_MERCHANDISE", 2_864],
  ["ZZ GARAGE 0303", "Zz Garage", "GENERAL_SERVICES", 7_149],
  ["ZZ FLORIST 0404", "Zz Florist", "GENERAL_MERCHANDISE", 3_575],
] as const;

export function withUnrelatedCharges(data: DetectionInput): DetectionInput {
  const account = data.accounts.find((a) => a.type === "credit") ?? data.accounts[0]!;
  const rows: DetectionTransaction[] = SHOPS.map(
    ([description, merchantName, primary, cents], i) => ({
      id: `unrelated-${i}`,
      accountId: account.id,
      plaidTransactionId: null,
      date: addDays(data.asOf, -(9 + i * 23)),
      amountCents: cents,
      description,
      merchantName,
      pfcPrimary: primary,
      pfcDetailed: null,
      categorySource: "rule",
    }),
  );
  return { ...data, transactions: [...data.transactions, ...rows] };
}

// The ids of the transactions a set of cards rests on.
export function evidenceIds(cards: readonly { evidence: Record<string, unknown> }[]): Set<string> {
  const ids = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      const row = v as Record<string, unknown>;
      if (typeof row.id === "string" && typeof row.date === "string") ids.add(row.id);
      Object.values(row).forEach(walk);
    }
  };
  cards.forEach((c) => walk(c.evidence));
  return ids;
}

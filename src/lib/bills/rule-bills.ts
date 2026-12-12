import type { BillStatus, ChargeClass, CheckLevel, ClassSource, NoteKind } from "@/config/bills";
import { SUM_TOLERANCE_CENTS } from "@/config/bills";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { scopedFor } from "@/lib/db-scoped";
import { feeEntryFor } from "./classify";
import type { RuleBill } from "./findings";

// A person's bills as the pure rules take them (findings.ts), from the rows the checks kept. One mapping for
// the two places that need it: the findings stored when a bill changes (rebuild.ts), and the findings shown,
// worked out again from these rows whenever a page is opened (view.ts), so that what is shown is always
// as of the person's own day.

type BillRow = {
  id: string;
  status: string;
  statusReason: string | null;
  checkLevel: string;
  accountHash: string | null;
  billDate: Date | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  vendorKey: string | null;
  previousBalanceCents: number | null;
  paymentsCents: number | null;
  newChargesCents: number | null;
  totalDueCents: number | null;
};
type LineRow = {
  id: string;
  position: number;
  description: string;
  sectionHeading: string;
  quote: string;
  amountCents: number;
  isSubtotal: boolean;
  chargeClass: string;
  classSource: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  servicePosition: number | null;
  quoteLevel: string | null;
};
type NoteRow = {
  id: string;
  position: number;
  kind: string;
  onDate: Date | null;
  linePosition: number | null;
  quoteLevel: string | null;
};
type ServiceRow = {
  position: number;
  kind: string;
  name: string | null;
  speedDownMbps: number | null;
  speedUpMbps: number | null;
  lineCount: number | null;
  phoneNumber: string | null;
  serviceAddress: string | null;
};

export const BILL_ROWS_SELECT = {
  id: true,
  status: true,
  statusReason: true,
  checkLevel: true,
  accountHash: true,
  billDate: true,
  periodStart: true,
  periodEnd: true,
  vendorKey: true,
  previousBalanceCents: true,
  paymentsCents: true,
  newChargesCents: true,
  totalDueCents: true,
} as const;

const ready = (level: string | null) => (level === "row" || level === "page" ? level : null);
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

// The bill's own balance: previous balance, less payments, plus new charges, is the total due. Only when it
// prints all four.
function statementAddsUp(bill: BillRow): boolean | null {
  const { previousBalanceCents: before, paymentsCents: paid, newChargesCents: added } = bill;
  const due = bill.totalDueCents;
  if (before === null || paid === null || added === null || due === null) return null;
  return Math.abs(before - Math.abs(paid) + added - due) <= SUM_TOLERANCE_CENTS;
}

export function toRuleBill(
  bill: BillRow,
  lines: LineRow[],
  notes: NoteRow[],
  services: ServiceRow[],
): RuleBill {
  return {
    id: bill.id,
    billDate: day(bill.billDate) ?? "1970-01-01",
    accountHash: bill.accountHash,
    status: bill.status as BillStatus,
    checkLevel: bill.checkLevel as CheckLevel,
    // Lines are held to a stated total only when the bill states one.
    sumChecked: bill.newChargesCents !== null,
    // The checks end a bill with a text layer as needs_review unless the total it states is printed in
    // the file (validate.ts), so for a bill that passed them the total was found. A scan or a picture has
    // no text to find it in.
    totalInFile: bill.checkLevel === "text_checked" && bill.newChargesCents !== null,
    statementAddsUp: statementAddsUp(bill),
    periodStart: day(bill.periodStart),
    periodEnd: day(bill.periodEnd),
    vendorKey: bill.vendorKey,
    reason: bill.statusReason,
    services: services.map((s) => ({
      position: s.position,
      kind: s.kind,
      name: s.name,
      speedDownMbps: s.speedDownMbps,
      speedUpMbps: s.speedUpMbps,
      lineCount: s.lineCount,
      phoneNumber: s.phoneNumber,
      serviceAddress: s.serviceAddress,
    })),
    lines: lines.map((l) => ({
      id: l.id,
      position: l.position,
      description: l.description,
      quote: l.quote,
      sectionHeading: l.sectionHeading,
      amountCents: l.amountCents,
      isSubtotal: l.isSubtotal,
      chargeClass: l.chargeClass as ChargeClass,
      classSource: l.classSource as ClassSource,
      pageRead:
        l.classSource === "label_list"
          ? (feeEntryFor(bill.vendorKey, l.description)?.read ?? null)
          : null,
      periodStart: day(l.periodStart),
      periodEnd: day(l.periodEnd),
      servicePosition: l.servicePosition,
      quoteLevel: ready(l.quoteLevel),
    })),
    notes: notes.map((n) => ({
      id: n.id,
      position: n.position,
      kind: n.kind as NoteKind,
      onDate: day(n.onDate),
      linePosition: n.linePosition,
      quoteLevel: ready(n.quoteLevel),
    })),
  };
}

// The person's bills (all of them, or those that match) as the rules take them, through their own scoped
// client.
export async function loadRuleBills(
  userId: string,
  client: PrismaClient,
  where: Prisma.BusinessBillWhereInput = {},
): Promise<RuleBill[]> {
  const db = scopedFor(userId, client);
  const bills = await db.businessBills.findMany({ where, select: BILL_ROWS_SELECT });
  if (bills.length === 0) return [];
  const billId = { in: bills.map((b) => b.id) };
  const [lines, notes, services] = await Promise.all([
    db.businessBillLines.findMany({ where: { billId }, orderBy: { position: "asc" } }),
    db.businessBillNotes.findMany({ where: { billId }, orderBy: { position: "asc" } }),
    db.businessBillServices.findMany({ where: { billId }, orderBy: { position: "asc" } }),
  ]);
  const of = <T extends { billId: string }>(rows: T[], id: string) =>
    rows.filter((r) => r.billId === id);
  return bills.map((b) => toRuleBill(b, of(lines, b.id), of(notes, b.id), of(services, b.id)));
}

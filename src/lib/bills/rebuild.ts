import type { BillStatus, CheckLevel, ChargeClass, ClassSource, NoteKind } from "@/config/bills";
import { FINDINGS_RULE_VERSION } from "@/config/bills";
import { personTransaction, type PersonTx } from "@/lib/db-scoped";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { feeEntryFor } from "./classify";
import { buildFindings, type RuleBill } from "./findings";

// Findings are rebuilt, never edited: when a bill finishes reading, is deleted, or another bill of its
// account arrives, every finding of that account's bills is deleted and made again, in one
// transaction. A finding on a bill rests on the bills before it, so a change to any of them can change
// what a later one shows; rebuilding the whole account is the one rule with no exceptions.

const ready = (level: string | null) => (level === "row" || level === "page" ? level : null);
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

// The bills of an account, as the rules take them. A bill with no account hash is its own account.
async function ruleBills(tx: PersonTx, userId: string, where: object): Promise<RuleBill[]> {
  const bills = await tx.businessBill.findMany({
    where: { userId, ...where },
    select: {
      id: true,
      status: true,
      checkLevel: true,
      accountHash: true,
      billDate: true,
      vendorKey: true,
      newChargesCents: true,
      lines: true,
      notes: true,
      services: {
        select: {
          position: true,
          kind: true,
          name: true,
          speedDownMbps: true,
          speedUpMbps: true,
          lineCount: true,
        },
      },
    },
  });
  return bills.map((bill) => ({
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
    services: bill.services,
    lines: bill.lines.map((l) => ({
      id: l.id,
      position: l.position,
      description: l.description,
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
    notes: bill.notes.map((n) => ({
      id: n.id,
      position: n.position,
      kind: n.kind as NoteKind,
      onDate: day(n.onDate),
      linePosition: n.linePosition,
      quoteLevel: ready(n.quoteLevel),
    })),
  }));
}

// Inside a transaction the caller already holds. `accountHash`: the account whose bills to rebuild;
// `billId`: this bill as well (it may have none). Today is the person's own day.
export async function rebuildFindingsIn(
  tx: PersonTx,
  userId: string,
  { accountHash, billId }: { accountHash: string | null; billId: string | null },
  today: string,
): Promise<number> {
  const any = [...(accountHash ? [{ accountHash }] : []), ...(billId ? [{ id: billId }] : [])];
  if (any.length === 0) return 0;
  const bills = await ruleBills(tx, userId, { OR: any });
  if (bills.length === 0) return 0;
  const found = buildFindings(bills, today);
  await tx.businessBillFinding.deleteMany({
    where: { userId, billId: { in: bills.map((b) => b.id) } },
  });
  const data = bills.flatMap((bill) =>
    (found.get(bill.id)?.findings ?? []).map((f) => ({
      userId,
      billId: bill.id,
      code: f.code,
      kind: f.kind,
      amountCents: f.amountCents,
      per: f.per,
      confidencePct: f.confidencePct,
      lineIds: f.lineIds,
      noteIds: f.noteIds,
      facts: f.facts,
      ruleVersion: FINDINGS_RULE_VERSION,
    })),
  );
  if (data.length > 0) await tx.businessBillFinding.createMany({ data });
  return data.length;
}

export function rebuildFindings(
  userId: string,
  which: { accountHash: string | null; billId: string | null },
  today: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<number> {
  return personTransaction(userId, (tx) => rebuildFindingsIn(tx, userId, which, today), client);
}

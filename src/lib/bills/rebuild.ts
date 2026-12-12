import { FINDINGS_RULE_VERSION } from "@/config/bills";
import { personTransaction, type PersonTx } from "@/lib/db-scoped";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { buildFindings, type RuleBill } from "./findings";
import { BILL_ROWS_SELECT, toRuleBill } from "./rule-bills";

// Findings are rebuilt, never edited: when a bill finishes reading, is deleted, or another bill of its
// account arrives, every finding of that account's bills is deleted and made again, in one
// transaction. A finding on a bill rests on the bills before it, so a change to any of them can change
// what a later one shows; rebuilding the whole account is the one rule with no exceptions.
//
// What these rows hold is a record of what was found when the bill last changed, as of that day. What a
// page shows is worked out again from the bill's rows whenever it is opened (view.ts), so a window that
// has since passed, or come near, is as of today, and what was found but not sure enough is counted.

// The bills of an account, as the rules take them. A bill with no account hash is its own account.
async function ruleBills(tx: PersonTx, userId: string, where: object): Promise<RuleBill[]> {
  const bills = await tx.businessBill.findMany({
    where: { userId, ...where },
    select: {
      ...BILL_ROWS_SELECT,
      lines: true,
      notes: true,
      services: true,
    },
  });
  return bills.map((bill) => toRuleBill(bill, bill.lines, bill.notes, bill.services));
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
  // One person's findings are made again one transaction at a time: two bills of an account finishing at
  // the same moment would otherwise each rebuild without seeing the other's rows, and the later commit
  // would leave findings that rest on one bill only. Held to the end of the transaction.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bills:${userId}`}, 0))::text`;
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

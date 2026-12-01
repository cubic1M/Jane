import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, type PersonTx } from "@/lib/db-scoped";
import { RecordStoreError, recordLockKey } from "@/lib/record/subject";

// A bank link replaced by a full-history link (src/lib/plaid/replace.ts) is the same bank under a new
// item id. What the person told Jane about it moves to the new id: nothing is copied or created, the
// key the rows are about changes. Rows the new item already has are left, and the old item's
// duplicates of them go with the old item.
//
// moveBankFactsIn runs inside a person transaction the caller owns: the replacement's own commit, so
// the bank's new link and the move of its facts commit together or not at all (a failed move fails
// the replacement and nothing is lost; the person's next tap tries again).
export async function moveBankFactsIn(
  tx: PersonTx,
  userId: string,
  fromItemId: string,
  toItemId: string,
): Promise<number> {
  if (fromItemId === toItemId) return 0;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${recordLockKey(userId)}, 0))`;
  const there = await tx.recordFact.findMany({
    where: { userId, subjectKind: "bank", subjectKey: toItemId },
    select: { key: true, origin: true },
  });
  const rows = await tx.recordFact.findMany({
    where: { userId, subjectKind: "bank", subjectKey: fromItemId },
    select: { id: true, key: true, origin: true },
  });
  const free = rows.filter((r) => !there.some((t) => t.key === r.key && t.origin === r.origin));
  if (free.length === 0) return 0;
  const { count } = await tx.recordFact.updateMany({
    where: { id: { in: free.map((r) => r.id) }, userId },
    data: { subjectKey: toItemId },
  });
  return count;
}

// The same, as its own transaction.
export function moveBankFacts(
  userId: string,
  fromItemId: string,
  toItemId: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<number> {
  return personTransaction(
    userId,
    (tx) => moveBankFactsIn(tx, userId, fromItemId, toItemId),
    client,
  ).catch((error: unknown) => {
    throw new RecordStoreError(error);
  });
}

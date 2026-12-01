import { RECORD_FACTS, isRecordFactKey, type RecordFactKey } from "@/config/record-facts";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import {
  RecordStoreError,
  recordLockKey,
  subjectKeyOf,
  type RecordSubject,
} from "@/lib/record/subject";

// Taking facts back out of the record (prefill system). Forget means gone, in every door: Settings
// "Forget", "Delete all memory", removing a bank, a merchant with nothing left behind it, and
// deleting the account (which cascades from the user row). This is the one place rows are deleted
// from record_facts (src/lib/forget-doors.test.ts lists the callers). Separate from the tax record's
// forget on purpose: it deletes every subject, it never swallows a failure, and it touches nothing
// else.

type Options = { client?: PrismaClient };

// A failure of the database, without Prisma's text (it can carry the arguments of the call: a
// merchant key). Only the error's name and code reach a caller or a log.
const failed = (error: unknown): never => {
  throw new RecordStoreError(error);
};
const guarded = <T>(run: () => Promise<T>): Promise<T> => run().catch(failed);

// What to remove. `subject: "all"` is every row the person has; a subject is the rows about one
// self, merchant or bank; `keys` narrows either to those facts, or on their own means those facts
// for every subject. An empty scope is refused, so a caller that forgot to say what it wants cannot
// delete everything by accident.
export type ForgetScope = {
  keys?: readonly RecordFactKey[];
  subject?: RecordSubject | "all";
};

// Deletes the person's rows in the scope, in one transaction, and returns how many went. THROWS on
// any failure (the database, the audit log): a caller that reports "forgotten" has not been told so
// by a swallowed error. The audit log holds each fact's key and area, never its subject or value, and
// its entries are written INSIDE the transaction after the delete: if the log cannot take one the
// delete is rolled back and the forget fails for a retry (no row gone without its entry, no entry
// for a row still there). `stillWanted`, when given, is asked once the lock is held, and a false
// answer deletes nothing (the sweep uses it to re-check, under the lock, that a merchant is still gone).
export async function forgetRecordFacts(
  userId: string,
  scope: ForgetScope,
  { client = defaultClient, stillWanted }: Options & { stillWanted?: () => Promise<boolean> } = {},
): Promise<number> {
  const keys = scope.keys ?? [];
  if (keys.some((key) => !isRecordFactKey(key))) throw new Error("Not a record fact");
  if (scope.subject === undefined && keys.length === 0) {
    throw new Error("forgetRecordFacts needs a subject or keys");
  }
  const subject = scope.subject;
  const where = {
    userId,
    ...(keys.length > 0 ? { key: { in: [...keys] } } : {}),
    ...(subject && subject !== "all"
      ? { subjectKind: subject.kind, subjectKey: subjectKeyOf(subject) }
      : {}),
  };
  const gone = await personTransaction(
    userId,
    async (tx) => {
      // The same lock every write takes: a write that began before this forget cannot commit after it
      // and leave a row the person just deleted.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${recordLockKey(userId)}, 0))`;
      if (stillWanted && !(await stillWanted())) return [];
      const rows = await tx.recordFact.findMany({ where, select: { key: true } });
      if (rows.length === 0) return [];
      await tx.recordFact.deleteMany({ where });
      for (const key of new Set(rows.map((row) => row.key))) {
        await logAudit(
          { type: "user", id: userId },
          "record_fact_forgotten",
          { type: "user", id: userId },
          { key, area: isRecordFactKey(key) ? RECORD_FACTS[key].area : "unknown" },
        );
      }
      return rows.map((row) => row.key);
    },
    client,
  ).catch(failed);
  return gone.length;
}

// Rows about a merchant whose key `seenNow` does not name: the merchants the person's transactions and
// recurring streams still name (src/lib/evidence/orphans.ts works that out the way findings name
// them). What a person told Jane about a company they no longer see in their data goes with the
// data (a bank disconnected, an upload removed). Idempotent; throws on any failure so the next run
// tries again. How many rows went.
export async function forgetMerchantFactsNotIn(
  userId: string,
  seenNow: () => Promise<ReadonlySet<string>>,
  { client = defaultClient }: Options = {},
): Promise<number> {
  const held = await guarded(() =>
    scopedFor(userId, client).recordFacts.findMany({
      where: { subjectKind: "merchant" },
      select: { subjectKey: true },
      distinct: ["subjectKey"],
    }),
  );
  if (held.length === 0) return 0;
  const seen = await guarded(seenNow);
  let removed = 0;
  for (const { subjectKey } of held) {
    if (seen.has(subjectKey)) continue;
    removed += await forgetRecordFacts(
      userId,
      { subject: { kind: "merchant", key: subjectKey } },
      {
        client,
        // Looked at again once the lock is held: a sync that added this merchant since keeps its facts.
        stillWanted: async () => !(await guarded(seenNow)).has(subjectKey),
      },
    );
  }
  return removed;
}

// Whether the person has any row about a merchant (so the sweep above has something to look at).
export async function hasMerchantFacts(
  userId: string,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  return (
    (await guarded(() =>
      scopedFor(userId, client).recordFacts.count({ where: { subjectKind: "merchant" } }),
    )) > 0
  );
}

// Rows about a bank that is no longer one of the person's linked banks (replaced, revoked or removed
// by a path that does not go through removePlaidItem): the item id they name no longer exists.
export async function forgetOrphanedBankFacts(
  userId: string,
  { client = defaultClient }: Options = {},
): Promise<number> {
  const db = scopedFor(userId, client);
  const held = await guarded(() =>
    db.recordFacts.findMany({
      where: { subjectKind: "bank" },
      select: { subjectKey: true },
      distinct: ["subjectKey"],
    }),
  );
  if (held.length === 0) return 0;
  const linked = new Set(
    (await guarded(() => db.plaidItems.findMany({ select: { id: true } }))).map((item) => item.id),
  );
  let removed = 0;
  for (const { subjectKey } of held) {
    if (linked.has(subjectKey)) continue;
    removed += await forgetRecordFacts(
      userId,
      { subject: { kind: "bank", key: subjectKey } },
      { client },
    );
  }
  return removed;
}

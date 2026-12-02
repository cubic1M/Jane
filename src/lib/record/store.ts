import {
  RECORD_CONFIDENCE,
  RECORD_FACTS,
  RECORD_LIMITS,
  isRecordFactKey,
  type RecordArea,
  type RecordFactKey,
  type RecordOrigin,
  type RecordSubjectKind,
} from "@/config/record-facts";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { sensitiveCategory } from "@/lib/memory/sensitive";
import {
  RecordStoreError,
  recordLockKey,
  subjectKeyOf,
  type RecordSubject,
} from "@/lib/record/subject";
import { checkRecordValue, hasTooManyDigits, type RecordValueProblem } from "@/lib/record/validate";
import { systemDb } from "@/lib/system-db";
import { normalizeMerchant } from "@/data-sources/merchant";
import { todayOf } from "@/lib/today";

// The record of what a person told Jane, or copied from their own account, for filling things in
// (prefill system). One interface: read with what the person told beating what came from their
// account, and a write that REPLACES the one row in place, so a corrected value leaves no old copy
// in the table or the export. Sample and trial people write nothing. Values are checked by
// src/lib/record/validate.ts; rows are removed by src/lib/record/forget.ts.

type Options = { client?: PrismaClient; now?: Date };

export { RecordStoreError, subjectKeyOf, type RecordSubject };

export type RecordFactView = {
  key: RecordFactKey;
  subject: RecordSubject;
  value: string;
  source: RecordOrigin;
  // The person's own day it was true, YYYY-MM-DD.
  asOf: string;
  confidence: number;
};

type Row = {
  area: string;
  subjectKind: string;
  subjectKey: string;
  key: string;
  value: unknown;
  origin: string;
  asOf: Date;
  confidence: number;
};

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

function viewOf(row: Row): RecordFactView | null {
  const stored = (row.value as { v?: unknown } | null)?.v;
  if (!isRecordFactKey(row.key) || typeof stored !== "string") return null;
  const subject: RecordSubject =
    row.subjectKind === "self"
      ? { kind: "self" }
      : { kind: row.subjectKind as "merchant" | "bank", key: row.subjectKey };
  return {
    key: row.key,
    subject,
    value: stored,
    source: row.origin as RecordOrigin,
    asOf: dayOf(row.asOf),
    confidence: row.confidence,
  };
}

// One value per fact and subject: what they told Jane if there is one, else what came from their
// account.
function withPrecedence(rows: Row[]): RecordFactView[] {
  const best = new Map<string, RecordFactView>();
  for (const row of rows) {
    const view = viewOf(row);
    if (!view) continue;
    const id = `${view.key}\u0000${row.subjectKind}\u0000${row.subjectKey}`;
    const held = best.get(id);
    if (!held || (view.source === "told" && held.source !== "told")) best.set(id, view);
  }
  return [...best.values()];
}

export async function readRecordFacts(
  userId: string,
  {
    area,
    subject,
    client = defaultClient,
  }: { area?: RecordArea; subject?: RecordSubject; client?: PrismaClient } = {},
): Promise<RecordFactView[]> {
  const rows = await scopedFor(userId, client).recordFacts.findMany({
    where: {
      ...(area ? { area } : {}),
      ...(subject ? { subjectKind: subject.kind, subjectKey: subjectKeyOf(subject) } : {}),
    },
    orderBy: [{ key: "asc" }, { subjectKey: "asc" }, { origin: "asc" }],
  });
  return withPrecedence(rows);
}

export async function readRecordFact(
  userId: string,
  key: RecordFactKey,
  subject: RecordSubject,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<RecordFactView | null> {
  const rows = await scopedFor(userId, client).recordFacts.findMany({
    where: { key, subjectKind: subject.kind, subjectKey: subjectKeyOf(subject) },
  });
  return withPrecedence(rows)[0] ?? null;
}

export type RecordWrite = {
  key: string;
  subject: RecordSubject;
  value: unknown;
  origin: RecordOrigin;
  // "fill:<entry>:<blank>": where in the app it was typed.
  sourceRef?: string;
  // For a merchant fact: the name the person sees, checked with the key for a sensitive category.
  merchantName?: string;
  // For a choice: the values the blank offers.
  choices?: readonly string[];
};

export type RecordWriteResult =
  | { ok: true; outcome: "created" | "replaced" }
  | {
      ok: false;
      reason:
        "sample" | "unknown_key" | "subject" | "sensitive" | "cap" | "source" | RecordValueProblem;
    };

// "fill:<entry id>:<blank id>".
const SOURCE_REF = /^fill:[a-z0-9-]{1,60}:[a-z0-9_]{1,40}$/;

// A failure of the database, without Prisma's text (it can carry the arguments of the call).
const failed = (error: unknown): never => {
  throw new RecordStoreError(error);
};
const guarded = <T>(run: () => Promise<T>): Promise<T> => run().catch(failed);

const refuse = (reason: Extract<RecordWriteResult, { ok: false }>["reason"]) =>
  ({ ok: false, reason }) as const;

// A subject that fits the key's kind (a self fact has none; a merchant or bank fact has one, short and
// plain).
function subjectFits(kind: RecordSubjectKind, subject: RecordSubject): boolean {
  if (subject.kind !== kind) return false;
  if (subject.kind === "self") return true;
  const key = subject.key;
  return (
    key.length > 0 &&
    key.length <= RECORD_LIMITS.subjectKeyMaxChars &&
    key === key.trim() &&
    !/[\u0000-\u001f\u007f]/.test(key)
  );
}

// A merchant's key is the one the rest of Jane gives it: normalizeMerchant's key (lower case, words
// separated by spaces), so a key that is not its own normalized form was not made that way and the
// sweep (src/lib/evidence/orphans.ts) would not find it. A bank's key is the id of one of the
// person's own linked banks, so no other string is kept. A merchant's key may not hold 8 or more
// digits (a bank's own id is mostly digits and letters, so it is checked against the person's items).
async function subjectKnown(
  userId: string,
  subject: RecordSubject,
  client: PrismaClient,
): Promise<boolean> {
  if (subject.kind === "self") return true;
  if (subject.kind === "merchant") {
    return !hasTooManyDigits(subject.key) && normalizeMerchant(subject.key)?.key === subject.key;
  }
  const item = await scopedFor(userId, client).plaidItems.findFirst({
    where: { id: subject.key },
    select: { id: true },
  });
  return item !== null;
}

// Whether a merchant is in a sensitive category, decided here from the key itself, the name the
// caller gives when it gives one, and the name the merchant directory holds for that key, each read
// as written and with hyphens and punctuation turned into spaces. A key that holds no letters at all
// cannot be judged, so it counts as sensitive: nothing is stored.
export async function merchantIsSensitive(
  key: string,
  name: string | undefined,
  client: PrismaClient,
): Promise<boolean> {
  if (!/\p{L}/u.test(key)) return true;
  const listed = await systemDb(
    "Merchants are shared reference data, no one's own",
    client,
  ).merchant.findUnique({ where: { key }, select: { name: true, aliases: true } });
  const text = [key, name ?? "", listed?.name ?? "", ...(listed?.aliases ?? [])].join(" ");
  const plain = text.normalize("NFKC").replace(/[^\p{L}\p{N}']+/gu, " ");
  return sensitiveCategory(text) !== null || sensitiveCategory(plain) !== null;
}

// LOCK ORDER. A write reads the person's own linked banks (subjectKnown) BEFORE it takes the record
// lock, and inside the lock it takes no row lock on any other table (the bank re-check below is a
// plain read). The bank replacement (src/lib/plaid/replace.ts) takes link, account and transaction
// row locks first and the record lock last (moveBankFactsIn). So the two never wait on each other in
// a circle: the order is always the other tables' rows, then the record lock, then record_facts
// rows, and this write and the forget (forget.ts) only ever take the last two.
//
// Saves one fact, replacing the person's earlier value for the same fact, subject and origin.
// Refuses (never throws) for a key not in the registry, a subject that does not fit, a value the
// rules do not allow, a merchant in a sensitive category, a sample or trial person, and a person
// already at the cap for the area. A database failure throws.
export async function writeRecordFact(
  userId: string,
  input: RecordWrite,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<RecordWriteResult> {
  // A sample person and a trial person leave no trace in the record. A statement trial is a real
  // person's own data, so it is not one of them (onSampleDataOnly).
  if (await guarded(() => onSampleDataOnly(userId, { client }))) return refuse("sample");
  if (!isRecordFactKey(input.key)) return refuse("unknown_key");
  const key = input.key;
  const spec = RECORD_FACTS[key];
  if (!subjectFits(spec.subject, input.subject)) return refuse("subject");
  // Nothing is stored about a merchant in a sensitive category (health, religion, politics, sexual
  // orientation, ethnicity, immigration): the sheet still fills and asks each time. Decided here for
  // every write about a merchant, whatever the caller passed.
  const merchantKey = input.subject.kind === "merchant" ? input.subject.key : null;
  if (
    merchantKey !== null &&
    (await guarded(() => merchantIsSensitive(merchantKey, input.merchantName, client)))
  ) {
    return refuse("sensitive");
  }
  if (!(await guarded(() => subjectKnown(userId, input.subject, client)))) {
    return refuse("subject");
  }
  // Where in the app it was typed, and nothing else: never a place to put text.
  if (
    input.sourceRef !== undefined &&
    (!SOURCE_REF.test(input.sourceRef) || hasTooManyDigits(input.sourceRef))
  ) {
    return refuse("source");
  }
  const checked = checkRecordValue(spec.type, input.value, { choices: input.choices });
  if (!checked.ok) return refuse(checked.problem);

  const asOf = new Date(`${await todayOf(userId, { client, now })}T00:00:00Z`);
  const subjectKey = subjectKeyOf(input.subject);
  const origin = input.origin;
  // The key and the area, never the subject or the value. Written INSIDE the person's transaction,
  // after the write and before it commits: if the audit log cannot take the entry the whole save is
  // rolled back, so a saved fact is never without its entry (an entry whose commit then fails is the
  // harmless extra).
  const audit = () =>
    logAudit(
      { type: "user", id: userId },
      "record_fact_saved",
      { type: "user", id: userId },
      { key, area: spec.area },
    );
  const result = await personTransaction(
    userId,
    async (tx) => {
      // One write at a time per person, so two at once cannot both pass the cap.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${recordLockKey(userId)}, 0))`;
      // A bank link replaced by a full-history link (src/lib/plaid/replace.ts) moves its facts to the
      // new link in its own commit, under this same lock. A write that waited for that commit finds
      // the link replaced and is refused (the next tap lands on the new link) instead of leaving a
      // row on a link that is about to be removed. A plain read: no row lock, so it cannot join a
      // lock cycle.
      if (input.subject.kind === "bank") {
        const live = await tx.plaidItem.findFirst({
          where: { id: input.subject.key, userId, status: { notIn: ["replaced", "replacing"] } },
          select: { id: true },
        });
        if (!live) return "subject" as const;
      }
      const where = { userId, subjectKind: spec.subject, subjectKey, key, origin };
      const held = await tx.recordFact.findFirst({ where, select: { id: true } });
      const data = {
        value: { v: checked.value },
        asOf,
        confidence: RECORD_CONFIDENCE[origin],
        sourceRef: input.sourceRef ?? null,
        recordedAt: now,
      };
      if (held) {
        await tx.recordFact.update({ where: { id: held.id }, data });
        await audit();
        return "replaced" as const;
      }
      const inArea = await tx.recordFact.count({ where: { userId, area: spec.area } });
      if (inArea >= RECORD_LIMITS.rowsPerArea) return "cap" as const;
      await tx.recordFact.create({
        data: {
          userId,
          area: spec.area,
          subjectKind: spec.subject,
          subjectKey,
          key,
          origin,
          ...data,
        },
      });
      await audit();
      return "created" as const;
    },
    client,
  ).catch(failed);
  if (result === "cap" || result === "subject") return refuse(result);
  return { ok: true, outcome: result };
}

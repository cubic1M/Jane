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
import { subjectKeyOf, type RecordSubject } from "@/lib/record/subject";
import { checkRecordValue, type RecordValueProblem } from "@/lib/record/validate";
import { todayOf } from "@/lib/today";

// The record of what a person told Jane, or copied from their own account, for filling things in
// (prefill system). One interface: read with what the person told beating what came from their
// account, and a write that REPLACES the one row in place, so a corrected value leaves no old copy
// in the table or the export. Sample and trial people write nothing. Values are checked by
// src/lib/record/validate.ts; rows are removed by src/lib/record/forget.ts (a later PR).

type Options = { client?: PrismaClient; now?: Date };

export { subjectKeyOf, type RecordSubject };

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

const refuse = (reason: Extract<RecordWriteResult, { ok: false }>["reason"]) =>
  ({ ok: false, reason }) as const;

// A subject that fits the key (a self fact has none; a merchant or bank fact has one, short and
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
  if (await onSampleDataOnly(userId, { client })) return refuse("sample");
  if (!isRecordFactKey(input.key)) return refuse("unknown_key");
  const key = input.key;
  const spec = RECORD_FACTS[key];
  if (!subjectFits(spec.subject, input.subject)) return refuse("subject");
  // Nothing is stored about a merchant in a sensitive category (health, religion, politics, sexual
  // orientation, ethnicity, immigration): the sheet still fills and asks each time.
  if (
    spec.subject === "merchant" &&
    input.subject.kind === "merchant" &&
    sensitiveCategory(`${input.subject.key} ${input.merchantName ?? ""}`) !== null
  ) {
    return refuse("sensitive");
  }
  // Where in the app it was typed, and nothing else: never a place to put text.
  if (input.sourceRef !== undefined && !SOURCE_REF.test(input.sourceRef)) return refuse("source");
  const checked = checkRecordValue(spec.type, input.value, { choices: input.choices });
  if (!checked.ok) return refuse(checked.problem);

  const asOf = new Date(`${await todayOf(userId, { client, now })}T00:00:00Z`);
  const subjectKey = subjectKeyOf(input.subject);
  const origin = input.origin;
  const result = await personTransaction(
    userId,
    async (tx) => {
      // One write at a time per person, so two at once cannot both pass the cap.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`record_facts:${userId}`}, 0))`;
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
      return "created" as const;
    },
    client,
  );
  if (result === "cap") return refuse("cap");
  // The key and the area, never the subject or the value. A failure here reaches the caller; the
  // value is saved, and saving it again replaces it and records it.
  await logAudit(
    { type: "user", id: userId },
    "record_fact_saved",
    { type: "user", id: userId },
    { key, area: spec.area },
  );
  return { ok: true, outcome: result };
}

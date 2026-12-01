import type { RecordSubjectKind } from "@/config/record-facts";

// What a record fact is about. "self" has no key; a merchant's is its directory key; a bank's is our
// id for the item (never Plaid's).
export type RecordSubject =
  { kind: "self" } | { kind: Exclude<RecordSubjectKind, "self">; key: string };

export const subjectKeyOf = (subject: RecordSubject): string =>
  subject.kind === "self" ? "" : subject.key;

// The advisory lock every write and every forget of one person's record takes, so a write that began
// before "Delete all memory" cannot commit after it and leave a row behind.
export const recordLockKey = (userId: string): string => `record_facts:${userId}`;

// A failure of the record's own database calls, without the text Prisma adds (which can carry the
// arguments of the failed call: a merchant key or a stored value). Only the error's name and code.
export class RecordStoreError extends Error {
  readonly code: string;
  constructor(cause: unknown) {
    const c = cause as { name?: unknown; code?: unknown } | null;
    const code =
      typeof c?.code === "string" ? c.code : typeof c?.name === "string" ? c.name : "unknown";
    super(`record store failed (${code})`);
    this.name = "RecordStoreError";
    this.code = code;
  }
}

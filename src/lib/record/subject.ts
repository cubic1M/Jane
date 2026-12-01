import type { RecordSubjectKind } from "@/config/record-facts";

// What a record fact is about. "self" has no key; a merchant's is its directory key; a bank's is our
// id for the item (never Plaid's).
export type RecordSubject =
  { kind: "self" } | { kind: Exclude<RecordSubjectKind, "self">; key: string };

export const subjectKeyOf = (subject: RecordSubject): string =>
  subject.kind === "self" ? "" : subject.key;

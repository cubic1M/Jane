"use server";

import { revalidatePath } from "next/cache";
import { isRecordFactKey } from "@/config/record-facts";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { log } from "@/lib/log";
import { forgetRecordFacts } from "@/lib/record/forget";
import { findRecordFactRow } from "@/lib/record/list";
import { RecordStoreError, writeRecordFact, type RecordWriteResult } from "@/lib/record/store";
import { hit } from "@/lib/rate-limit";
import { requireUser } from "@/lib/session";

// The names and emails Jane keeps to fill things in (src/lib/record/), on What Jane knows
// (/settings/memory): saving the person's own name or email for letters, and forgetting one fact.
// Always the signed-in person's own (the helpers scope to them); the audit log is written by the
// store (the key and area, never the value); nothing is logged here but a code.

export type RecordActionResult = { ok: boolean; message: string; fact?: string };
export type RecordActionState = RecordActionResult | null;

const FORGET_FAILED = "That wasn't forgotten. Try again.";
const SAVE_FAILED = "That wasn't saved. Try again.";
const SAMPLE = "This is sample data, so nothing is saved.";
const TOO_MANY = "That's a lot of changes. Try again in a few minutes.";

// The only two facts a person types in on this page, and so the only writers of these two keys.
const CONTACT = {
  name: { key: "contact.full_name", label: "name" },
  email: { key: "contact.email", label: "email" },
} as const;

const SAY_NO: Partial<Record<Extract<RecordWriteResult, { ok: false }>["reason"], string>> = {
  sample: SAMPLE,
  name: "Use letters, spaces and . ' - , · only, with at least two letters, like Priya Raman.",
  email: "Enter one email address, like priya@example.com.",
  digits: "Leave out long numbers. Jane doesn't keep them.",
  cap: "Jane is keeping as much as it can for now. Forget something first.",
};

// A database failure, said in a code and nothing else: the person's value is never in a log.
const logFailure = (event: string, error: unknown) =>
  log.error(event, { code: error instanceof RecordStoreError ? error.code : "unknown" });

export async function saveContactFact(
  _previous: RecordActionState,
  formData: FormData,
): Promise<RecordActionResult> {
  const user = await requireUser();
  const which = String(formData.get("fact") ?? "");
  if (which !== "name" && which !== "email") return { ok: false, message: SAVE_FAILED };
  const fact = CONTACT[which];
  let result: RecordWriteResult;
  try {
    // The guards are inside the try: a database failure in them is said in a sentence too.
    if (!(await hit("recordEdits", user.id)).ok) {
      return { ok: false, message: TOO_MANY, fact: which };
    }
    if (await onSampleDataOnly(user.id)) return { ok: false, message: SAMPLE, fact: which };
    result = await writeRecordFact(user.id, {
      key: fact.key,
      subject: { kind: "self" },
      value: String(formData.get("value") ?? ""),
      origin: "told",
    });
  } catch (error) {
    logFailure("Saving a record fact failed", error);
    return { ok: false, message: SAVE_FAILED, fact: which };
  }
  if (!result.ok) return { ok: false, message: SAY_NO[result.reason] ?? SAVE_FAILED, fact: which };
  revalidatePath("/settings/memory");
  return { ok: true, message: "Saved.", fact: which };
}

const GONE = "That is already gone.";

// Forgets one fact by the id of its row: another person's id, or one that is not there, finds
// nothing (the read is scoped to the signed-in person) and nothing is deleted. It forgets the fact
// for that subject whatever its origin: a told value and a copy of their account's name for the same
// fact go together (one audit entry), since forgotten means gone. Every path that says the fact is
// not there refreshes the page, so a second tab does not go on listing it.
export async function forgetRecordFactAction(
  _previous: RecordActionState,
  formData: FormData,
): Promise<RecordActionResult> {
  const user = await requireUser();
  const id = String(formData.get("factId") ?? "");
  const gone = (): RecordActionResult => {
    revalidatePath("/settings/memory");
    return { ok: false, message: GONE };
  };
  try {
    if (!(await hit("recordForgets", user.id)).ok) return { ok: false, message: TOO_MANY };
    if (await onSampleDataOnly(user.id)) return { ok: false, message: SAMPLE };
    const row = id.length > 0 && id.length <= 64 ? await findRecordFactRow(user.id, id) : null;
    if (!row || !isRecordFactKey(row.key)) return gone();
    const removed = await forgetRecordFacts(user.id, {
      keys: [row.key],
      subject:
        row.subjectKind === "self"
          ? { kind: "self" }
          : { kind: row.subjectKind as "merchant" | "bank", key: row.subjectKey },
    });
    if (removed === 0) {
      // Another tab (or a double tap) took it first, or a bank link was replaced and the fact moved
      // to the new link. Gone for this id: say so. Still there: it is not forgotten.
      if ((await findRecordFactRow(user.id, id)) === null) return gone();
      return { ok: false, message: FORGET_FAILED };
    }
  } catch (error) {
    logFailure("Forgetting a record fact failed", error);
    return { ok: false, message: FORGET_FAILED };
  }
  revalidatePath("/settings/memory");
  return { ok: true, message: "Forgotten." };
}

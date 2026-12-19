"use server";

import { revalidatePath } from "next/cache";
import {
  checkOwnAiEntry,
  OWN_AI_NOT_SAVED,
  OWN_AI_SAVED,
  saveOwnAiEntry,
  type OwnAiFields,
} from "@/lib/gate-one-answers";
import { log } from "@/lib/log";
import { requireAdmin } from "@/lib/session";

// A refused entry comes back as it was typed, so the form keeps it to correct.
export type OwnAiState = { ok: boolean; message: string; fields?: OwnAiFields } | null;

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

// Gate 1's #6 entry on /admin/metrics (spec step 299): admin-only, checked, and saved with its
// audit row in one transaction.
export async function saveOwnAiAnswers(
  _previous: OwnAiState,
  formData: FormData,
): Promise<OwnAiState> {
  const admin = await requireAdmin();
  const now = new Date();
  const fields: OwnAiFields = {
    asked: field(formData, "asked"),
    saidYes: field(formData, "saidYes"),
    askedOn: field(formData, "askedOn"),
  };
  const checked = checkOwnAiEntry(fields, now);
  if (!checked.ok) return { ok: false, message: checked.message, fields };
  try {
    await saveOwnAiEntry(admin, checked.entry, { now });
  } catch (error) {
    // Nothing was kept (the entry and its audit row commit together): the form keeps what was typed.
    log.error("A Gate 1 #6 entry wasn't saved", { error: String(error) });
    return { ok: false, message: OWN_AI_NOT_SAVED, fields };
  }
  revalidatePath("/admin/metrics");
  return { ok: true, message: OWN_AI_SAVED };
}

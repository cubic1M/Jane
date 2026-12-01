"use server";

import { revalidatePath } from "next/cache";
import { correctFact, forgetEverything, forgetFact, MemoryError } from "@/lib/memory/facts";
import { log } from "@/lib/log";
import { stillThere, stillThereSentence } from "@/lib/memory/remaining";
import { RecordStoreError } from "@/lib/record/subject";
import { requireUser } from "@/lib/session";

// "What Jane knows about you" (/settings/memory): correcting or forgetting one fact, or all of
// Jane's memory, always the signed-in person's own (the helpers scope to them and log each to
// the audit log).

export type CorrectMemoryState = { id: string; message: string; ok: boolean } | null;

export async function correctMemoryFact(
  _previous: CorrectMemoryState,
  formData: FormData,
): Promise<CorrectMemoryState> {
  const user = await requireUser();
  const id = String(formData.get("factId") ?? "");
  try {
    await correctFact(user.id, id, String(formData.get("answer") ?? ""));
  } catch (error) {
    if (error instanceof MemoryError) return { id, message: error.message, ok: false };
    throw error;
  }
  revalidatePath("/settings/memory");
  return { id, message: "Thanks, I've got that.", ok: true };
}

export async function forgetMemoryFact(formData: FormData): Promise<void> {
  const user = await requireUser();
  await forgetFact(user.id, String(formData.get("factId") ?? ""));
  revalidatePath("/settings/memory");
}

// Only with the box ticked: it can't be undone. When it fails part-way the person is told what is
// still there (counts only), never "done".
export type DeleteAllResult = { ok: boolean; message: string };
export type DeleteAllState = DeleteAllResult | null;

export async function forgetAllMemory(
  _previous: DeleteAllState,
  formData: FormData,
): Promise<DeleteAllResult> {
  const user = await requireUser();
  if (formData.get("confirm") !== "yes") return { ok: false, message: "Tick the box first." };
  try {
    await forgetEverything(user.id);
  } catch (error) {
    log.error("Delete all memory failed", {
      code: error instanceof RecordStoreError ? error.code : "unknown",
      name: error instanceof Error ? error.name : "unknown",
    });
    const left = await stillThere(user.id).catch(() => null);
    return { ok: false, message: stillThereSentence(left) };
  }
  revalidatePath("/settings/memory");
  revalidatePath("/chat");
  return { ok: true, message: "All of it is deleted." };
}

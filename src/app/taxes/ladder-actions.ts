"use server";

import { revalidatePath } from "next/cache";
import { isFilingStatus } from "@/config/tax";
import { log } from "@/lib/log";
import { correctFact } from "@/lib/profile";
import { requireUser } from "@/lib/session";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { snapshotOf } from "@/lib/tax-ladder";
import type { Snapshot } from "@/lib/tax-ladder-words";
import { pointOutAction, undoPointOutAction, type PointOutState } from "./set-aside-actions";

// The calculation ladder's "this is wrong" and its undo (Tax T24): the same corrections as before
// (src/lib/tax-corrections.ts, saved through set-aside-actions.ts), with the estimate read before and
// after so the page can show what the answer changed.

export type LadderFixState = {
  ok: boolean;
  message: string;
  before?: Snapshot;
  after?: Snapshot;
} | null;

// The estimate is read before and after only to show what changed: a read that fails never turns a
// saved correction into an error (the person would send it again, and a payment would count twice).
async function snapshot(userId: string): Promise<Snapshot | undefined> {
  try {
    return snapshotOf(await loadTaxEstimate(userId));
  } catch (error) {
    log.error("The ladder could not read the estimate", { error: String(error) });
    return undefined;
  }
}

async function around(run: () => Promise<PointOutState>): Promise<NonNullable<LadderFixState>> {
  const user = await requireUser();
  const before = await snapshot(user.id);
  const done = await run();
  if (!done || !done.ok) return { ok: false, message: done?.message ?? "Something went wrong." };
  const after = await snapshot(user.id);
  return { ok: true, message: done.message, ...(before && after ? { before, after } : {}) };
}

export async function ladderFixAction(
  _previous: LadderFixState,
  formData: FormData,
): Promise<LadderFixState> {
  return around(() => pointOutAction(null, formData));
}

export async function ladderUndoAction(
  _previous: LadderFixState,
  formData: FormData,
): Promise<LadderFixState> {
  return around(() => undoPointOutAction(null, formData));
}

// "How do you file?" answered where the estimate says it assumed one: the same answer the profile
// takes (correctFact), so Forget takes it back and every page reads it.
export async function answerFilingAction(
  _previous: LadderFixState,
  formData: FormData,
): Promise<LadderFixState> {
  // Signed in first: nobody gets even the refusal of a bad answer.
  await requireUser();
  const status = String(formData.get("status") ?? "");
  if (!isFilingStatus(status)) return { ok: false, message: "Pick one of the four." };
  return around(async () => {
    const user = await requireUser();
    await correctFact(user.id, "filing_status", status);
    revalidatePath("/taxes");
    revalidatePath("/home");
    return { ok: true, message: "Thanks. Jane worked it out again with that." };
  });
}

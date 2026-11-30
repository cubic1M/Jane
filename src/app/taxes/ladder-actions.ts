"use server";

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

async function around(run: () => Promise<PointOutState>): Promise<NonNullable<LadderFixState>> {
  const user = await requireUser();
  const before = snapshotOf(await loadTaxEstimate(user.id));
  const done = await run();
  if (!done || !done.ok) return { ok: false, message: done?.message ?? "Something went wrong." };
  const after = snapshotOf(await loadTaxEstimate(user.id));
  return { ok: true, message: done.message, before, after };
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

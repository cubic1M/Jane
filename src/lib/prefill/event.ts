import { createHash } from "node:crypto";
import { sheetOn } from "@/config/prefill-flags";
import { firstUseInWindow } from "@/lib/rate-limit";
import type { PrismaClient } from "@/generated/prisma/client";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { track } from "@/lib/analytics";
import { db as defaultClient } from "@/lib/db";
import { loadSheet } from "@/lib/prefill/load/sheet";

// The funnel events of a sheet (design note E): opened, copied, opened in the mail app, saved as text
// or PDF, answered, done. Only analytics_events, and only the entry's id and counts: never a value, a
// name, a company, a bank or a ref. The ref is resolved to the person's own finding or tax year first
// (another person's or a made-up one is refused), and `track` skips trial people.

export const FILL_ACTIONS = [
  "opened",
  "copied",
  "mail",
  "saved_text",
  "saved_pdf",
  "answered",
  "done",
] as const;
export type FillAction = (typeof FILL_ACTIONS)[number];

export const isFillAction = (value: unknown): value is FillAction =>
  typeof value === "string" && (FILL_ACTIONS as readonly string[]).includes(value);

export async function recordFillEvent(
  userId: string,
  input: { entry: string; ref: string; action: FillAction },
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<boolean> {
  // Off for this person: nothing is counted, the same nothing as a ref that is not theirs.
  if (!sheetOn(await onSampleDataOnly(userId, { client }))) return false;
  const loaded = await loadSheet(userId, input.entry, input.ref, { client, now });
  if (!loaded) return false;
  const { counts } = loaded.sheet;
  // One of each step per sheet per day: what a person can write to the funnel is bounded by the
  // sheets they have, not by how often they send. The counter is the system's own (the ref is
  // hashed in its key); a repeat is counted as sent and writes nothing.
  const once = `${userId}:${input.action}:${loaded.entry.id}:${createHash("sha256").update(input.ref).digest("hex").slice(0, 16)}`;
  if (!(await firstUseInWindow("fillEventOnce", once, { client, now }))) return true;
  await track(userId, `fill_${input.action}`, {
    entry: loaded.entry.id,
    filled: counts.filled,
    total: counts.total,
    told: counts.told,
    bank: counts.bank,
  });
  return true;
}

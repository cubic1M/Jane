import { WATCH_DAYS } from "@/config/outcomes";
import type { PrismaClient } from "@/generated/prisma/client";
import { ACTION_FOR_FINDING, isFeeRequest } from "@/lib/cards";
import { DAY_MS } from "@/lib/dates";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { feeRefundKey, recordFeeRefundWatch } from "@/lib/outcomes";
import { feeRefundWatchOf } from "@/lib/prefill/fee-watch";
import { localDate, timezoneOf } from "@/lib/today";

// A bank-fees request marked done BEFORE the fee refund watch existed has no watch and, with the button
// gone, can never get one. The nightly run gives each such decision its watch once: anchored on the day
// it was marked (the row's done day is the decision's own diy_done_at), built from the fees the finding
// lists as of that day (a fee dated later is not in it; the account is read as it was that day, so a
// credit that came after still counts). Idempotent: a decision that has its row is left alone, and the
// row is written once. Skipped, and counted, when the finding lists no fees (or is gone), or when the
// day it was marked is more than twice the watch window ago (the nightly check no longer follows it).
//
// Counts for the ops log: how many rows were written and how many decisions were skipped, and why.
// Nothing is read or written for a person with no such decision.

export type BackfillCounts = {
  created: number;
  alreadyHad: number;
  skippedNoFees: number;
  skippedTooOld: number;
  // The listed fees are already on another request's watch.
  skippedOverlap: number;
};

export async function backfillFeeRefundWatches(
  userId: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<BackfillCounts> {
  const counts: BackfillCounts = {
    created: 0,
    alreadyHad: 0,
    skippedNoFees: 0,
    skippedTooOld: 0,
    skippedOverlap: 0,
  };
  const db = scopedFor(userId, client);
  const decisions = await db.decisions.findMany({
    where: { choice: "diy", diyDoneAt: { not: null }, undoneAt: null },
    select: { findingId: true, diyDoneAt: true, finding: { select: { type: true } } },
  });
  const requests = decisions.filter((d) => isFeeRequest(ACTION_FOR_FINDING[d.finding.type]));
  if (requests.length === 0) return counts;
  const timezone = await timezoneOf(userId, { client });
  for (const d of requests) {
    const sentAt = d.diyDoneAt!;
    const have = await db.suggestionOutcomes.count({
      where: { suggestionKey: feeRefundKey(d.findingId) },
    });
    if (have > 0) {
      counts.alreadyHad += 1;
      continue;
    }
    if (now.getTime() - sentAt.getTime() > 2 * WATCH_DAYS.fee_refund * DAY_MS) {
      counts.skippedTooOld += 1;
      continue;
    }
    const day = localDate(sentAt, timezone);
    const listed = await feeRefundWatchOf(userId, d.findingId, {
      client,
      listedBy: day,
      through: day,
    });
    if (!listed) {
      counts.skippedNoFees += 1;
      continue;
    }
    // Only a row that was written is counted (a watch that shares a fee with another request's is not).
    if (await recordFeeRefundWatch(userId, d.findingId, listed, { client, now: sentAt })) {
      counts.created += 1;
    } else {
      counts.skippedOverlap += 1;
    }
  }
  return counts;
}

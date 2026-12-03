import { WATCH_DAYS } from "@/config/outcomes";
import type { PrismaClient } from "@/generated/prisma/client";
import { ACTION_FOR_FINDING, isFeeRequest } from "@/lib/cards";
import { DAY_MS } from "@/lib/dates";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { feeRefundKey, recordFeeRefundWatch } from "@/lib/outcomes";
import { feesAsOf } from "@/lib/prefill/load/bank";
import { obj, text } from "@/lib/prefill/load/shared";
import { localDate, timezoneOf } from "@/lib/today";

// A bank-fees request marked done BEFORE the fee refund watch existed has no watch and, with the button
// gone, can never get one. The nightly run gives each such decision its watch once, anchored on the day it
// was marked (the row's done day is the decision's own diy_done_at).
//
// The fees are NOT read from the finding's evidence (a later scan rewrites it: a fee given back whole is
// gone from it, a part-credited one shows at what is left, so a refund that already arrived would be lost).
// They are the fees the request would have listed THAT DAY, from the account's own transactions as they
// stood then (feesAsOf, the same allocation as the fee card); credits dated on or after the marked day are
// not applied, so the watch finds and counts them, to the cent, once. All the finding is asked for is which
// account; if it can no longer say, or the account holds no such fee, the decision is skipped and counted,
// never guessed.
//
// Only decisions marked within twice the watch window are read (the nightly check no longer follows an older
// row, so an older refund is not counted). Idempotent: a decision with its row is left alone; a second
// worker losing the race counts as already had.
//
// Counts for the ops log: how many rows were written and how many decisions were skipped, and why.

export type BackfillCounts = {
  created: number;
  alreadyHad: number;
  skippedNoFees: number;
  // The listed fees are already on another request's watch.
  skippedOverlap: number;
};

export async function backfillFeeRefundWatches(
  userId: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<BackfillCounts> {
  const counts: BackfillCounts = { created: 0, alreadyHad: 0, skippedNoFees: 0, skippedOverlap: 0 };
  const db = scopedFor(userId, client);
  const since = new Date(now.getTime() - 2 * WATCH_DAYS.fee_refund * DAY_MS);
  const decisions = await db.decisions.findMany({
    where: { choice: "diy", diyDoneAt: { gte: since }, undoneAt: null },
    select: {
      findingId: true,
      diyDoneAt: true,
      finding: { select: { type: true, evidence: true } },
    },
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
    const accountId = text(obj(d.finding.evidence).accountId);
    const listed = accountId
      ? await feesAsOf(userId, accountId, localDate(sentAt, timezone), { client })
      : null;
    if (!listed) {
      counts.skippedNoFees += 1;
      continue;
    }
    try {
      // Only a row that was written is counted (a watch that shares a fee with another request's is not).
      const written = await recordFeeRefundWatch(
        userId,
        d.findingId,
        {
          watch: { kind: "fee_refund", accountId: listed.accountId, feeTxIds: listed.feeTxIds },
          expectedCents: listed.totalCents,
        },
        { client, now: sentAt },
      );
      if (written) counts.created += 1;
      else counts.skippedOverlap += 1;
    } catch (error) {
      // Two workers at once: the other one wrote it (the key is unique per person).
      if ((error as { code?: string })?.code !== "P2002") throw error;
      counts.alreadyHad += 1;
    }
  }
  return counts;
}

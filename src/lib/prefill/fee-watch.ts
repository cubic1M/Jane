import type { PrismaClient } from "@/generated/prisma/client";
import type { Watch } from "@/detectors/contract";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { listedFees, liveFeeLeft } from "@/lib/prefill/load/bank";

// The fee refund watch for a bank-fees finding the person has sent a message about ("I sent it"): the
// fees the message listed, by their transaction ids and the account, and the message's own total of them
// as the amount expected. Built from the same lines the sheet lists (listedFees), so the watch is for
// exactly the fees the person asked about. No fee text, no bank name and no account number is kept: the
// ids are internal. Null when the sheet lists no fees (nothing to watch).
export async function feeRefundWatchOf(
  userId: string,
  findingId: string,
  // The day the person said yes (their own day): a fee dated after it cannot have been in the message
  // they prepared, so a scan that added one since does not put it on the watch.
  {
    client = defaultClient,
    listedBy,
    through,
  }: { client?: PrismaClient; listedBy?: string; through?: string } = {},
): Promise<{ watch: Watch; expectedCents: number } | null> {
  const finding = await scopedFor(userId, client).findings.findFirst({
    where: { id: findingId, type: "bank_fees" },
    select: { type: true, evidence: true },
  });
  if (!finding) return null;
  const listed = listedFees(
    finding,
    await liveFeeLeft(userId, finding.evidence, { client, through }),
  );
  if (!listed) return null;
  const kept = listedBy ? listed.fees.filter((fee) => fee.date <= listedBy) : listed.fees;
  if (kept.length === 0) return null;
  return {
    watch: { kind: "fee_refund", accountId: listed.accountId, feeTxIds: kept.map((fee) => fee.id) },
    expectedCents: kept.reduce((sum, fee) => sum + fee.cents, 0),
  };
}

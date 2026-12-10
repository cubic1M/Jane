import { BILL_READING_MAX_MINUTES } from "@/config/bills";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { trackQuietly } from "@/lib/track-quietly";

// A bill whose job never finished (a crash, a runner that went away, a failure on every try that the job
// could not record) would read for ever. Past BILL_READING_MAX_MINUTES it is ended as failed with
// `read_failed`, once, by whoever next looks at it. A bill that never finished has no findings or rows to
// tidy. True when this call ended it.
export async function endStuckBill(
  userId: string,
  billId: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<boolean> {
  const cutoff = new Date(now.getTime() - BILL_READING_MAX_MINUTES * 60_000);
  const { count } = await scopedFor(userId, client).businessBills.updateMany({
    where: { id: billId, status: { in: ["uploaded", "reading"] }, updatedAt: { lt: cutoff } },
    data: { status: "failed", statusReason: "read_failed", readAt: now },
  });
  if (count === 0) return false;
  await logAudit(
    { type: "user", id: userId },
    "business_bill_failed",
    { type: "business_bill", id: billId },
    { reason: "stuck" },
  );
  await trackQuietly(userId, "business_read_failed", { reason: "stuck" });
  return true;
}

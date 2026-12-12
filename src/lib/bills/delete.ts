import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { personTransaction } from "@/lib/db-scoped";
import { removePracticeOf } from "@/lib/practice/engine/cleanup";
import { todayOf } from "@/lib/today";
import { lockBills, rebuildFindingsIn } from "./rebuild";

// A bill deleted goes with its file and every row read from it. The findings of the bills of its
// account that remain are made again at once: a "price rose" finding must not stand on a bill that is
// gone.
export async function deleteBill(
  userId: string,
  billId: string,
  {
    client = defaultClient,
    now = new Date(),
    today: given,
  }: { client?: PrismaClient; now?: Date; today?: string } = {},
): Promise<boolean> {
  const today = given ?? (await todayOf(userId, { client, now }));
  const gone = await personTransaction(
    userId,
    async (tx) => {
      await lockBills(tx, userId);
      const bill = await tx.businessBill.findFirst({
        where: { id: billId, userId },
        select: { accountHash: true },
      });
      if (!bill) return false;
      await tx.businessBill.delete({ where: { id: billId, userId } });
      await rebuildFindingsIn(tx, userId, { accountHash: bill.accountHash, billId: null }, today);
      return true;
    },
    client,
  );
  if (gone) {
    // A practice made from this bill held a copy of it: it goes too.
    await removePracticeOf(userId, { billId }, client);
    await logAudit({ type: "user", id: userId }, "business_bill_deleted", {
      type: "business_bill",
      id: billId,
    });
  }
  return gone;
}

import { ACCESS_EVENTS } from "@/config/access-log";
import type { PlaidApi } from "plaid";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { ownerStamp } from "@/lib/practice/ids";
import { removePlaidItem } from "@/lib/plaid/remove";
import { deleteTrialPerson } from "@/lib/trial-delete";
import { isStatementTrialUser } from "@/lib/trial-ids";
import { systemTransaction } from "@/lib/system-db";

// "Delete all my data": every linked bank is removed at Plaid first, then the user row,
// which takes every user-owned row with it (ON DELETE CASCADE), the beta's activity log
// (activity_events) included. If Plaid can't be reached
// the account stays and the person can simply try again; banks already removed on the way stay
// removed. Only the audit log keeps a record (with the time, IP address and browser, like every
// access-log entry), and the account isn't deleted unless that record is written.
export async function deleteAllData(
  userId: string,
  { client = defaultClient, api: given }: { client?: PrismaClient; api?: PlaidApi } = {},
): Promise<void> {
  // A temporary try has no bank, and goes the one way that leaves only its start and delete record.
  if (isStatementTrialUser(userId)) {
    await deleteTrialPerson(userId, "start_over", { client });
    return;
  }
  const items = await scopedFor(userId, client).plaidItems.findMany({ select: { id: true } });
  for (const item of items) {
    await removePlaidItem(userId, item.id, "user_deleted_data", { client, api: given });
  }
  // An old Robinhood connection (the link was removed): its row and tokens go by table.
  await scopedFor(userId, client).robinhoodConnections.deleteMany({});
  // The closed beta's lists are keyed by email, not the user row: the invite they used and
  // any waitlist entry go too (a new account would need a new invite).
  const user = await scopedFor(userId, client).me.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  const why = "Account deletion: the beta lists and a household's bills aren't the person's own";
  await systemTransaction(
    why,
    async (tx) => {
      // Held to the end: a bank linked from another tab waits, and finds no account to join.
      await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`;
      // A bank linked since the list above would go with the user row and never be ended at Plaid.
      // Failing leaves everything in place, and trying again removes it.
      if ((await tx.plaidItem.count({ where: { userId } })) > 0) {
        throw new Error("A bank was linked while this account was being deleted");
      }
      // Their ids and any error text. One still running keeps its row, and ends as "person gone".
      await tx.$executeRaw`DELETE FROM jobs
        WHERE status <> 'running' AND payload->>'userId' = ${userId}`;
      if (user?.email) {
        await tx.betaAccess.deleteMany({ where: { email: user.email } });
        await tx.waitlistEntry.deleteMany({ where: { email: user.email } });
        // Sign-in links not yet used (one asked for twice, or a sign-up whose email didn't send) hold
        // the address until they expire: gone now too (debugger 11-13).
        await tx.verificationToken.deleteMany({
          where: { identifier: { equals: user.email, mode: "insensitive" } },
        });
        // A code locked to their address (/admin/invites) forgets it, and with no address on it
        // nobody else may use it.
        await tx.inviteCode.updateMany({
          where: { email: user.email.toLowerCase() },
          data: { email: null, revokedAt: new Date() },
        });
        // Request counters keyed by the email or the id: "You can delete everything" (/privacy), so
        // not a day later, when they'd expire (debugger 11-03).
        await tx.rateLimit.deleteMany({
          where: {
            OR: [
              { key: { endsWith: `:email:${user.email.toLowerCase()}` } },
              { key: { endsWith: `:${userId}` } },
              // A tap on one of their messages, "chatTapInFlight:<id>:<message>" (debugger 11-05).
              { key: { contains: `:${userId}:` } },
            ],
          },
        });
      }
      // Their share link stops working and forgets the card it showed. The code stays, so
      // friends who already redeemed it keep their place.
      await tx.inviteCode.updateMany({
        where: { sharedById: userId },
        data: { revokedAt: new Date(), sharedById: null, cardKind: null, cardValue: null },
      });
      // Shared bills belong to the household, not the user row, so they're ended here, as when
      // someone leaves; the partner keeps the household and their own data. Read and held here: a
      // person who has just left takes none of the bills with them.
      const [membership] = await tx.$queryRaw<{ household_id: string }[]>`
        SELECT household_id FROM household_members WHERE user_id = ${userId} FOR UPDATE`;
      if (membership) {
        const where = { where: { householdId: membership.household_id } };
        await tx.sharedCharge.deleteMany(where);
        await tx.settlement.deleteMany(where);
      }
      // /privacy says only a record that the deletion happened stays, in the security log. The rest of
      // the audit log holds things like a medical provider or a tax tag, and has no tie to the user
      // row to go with it.
      await tx.auditLog.deleteMany({
        where: {
          OR: [
            { actorId: userId },
            { targetId: userId },
            { metadata: { path: ["user_id"], equals: userId } },
          ],
          event: { notIn: [...ACCESS_EVENTS] },
          // What someone did as the team isn't theirs to erase by deleting their account.
          actorType: { not: "admin" },
        },
      });
      // Their practice negotiations hold a copy of their bills: gone with them, jobs and all.
      const practice = (
        await tx.user.findMany({
          where: { id: { startsWith: ownerStamp(userId) } },
          select: { id: true },
        })
      ).map((p) => p.id);
      if (practice.length > 0) {
        await tx.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${practice})`;
        await tx.user.deleteMany({ where: { id: { in: practice } } });
      }
      await tx.user.delete({ where: { id: userId } });
      // Last, and in the same transaction: it throws, and nothing is deleted.
      await logAudit(
        { type: "user", id: userId },
        "user_data_deleted",
        { type: "user", id: userId },
        { plaid_items_removed: items.length },
        { tx },
      );
    },
    client,
  );
}

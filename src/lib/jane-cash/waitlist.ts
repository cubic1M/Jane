import type { JaneCashFrom } from "@/config/jane-cash";
import type { PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { logAudit, type AuditEvent } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";

// The Jane Cash waitlist (spec step 298): the only writer of jane_cash_waitlist. A join is its own
// small write, like the membership Reserve: never through recordDecision, which saves the card with
// its amounts, and it touches no finding, decision or suggestion answer, so the card it was tapped
// on stays where it was, unanswered. No amount, rate or balance anywhere: the row is who and when,
// and the audit row and the analytics event carry only where the join came from (the card, the plan
// item or the box on /report). Nobody on the list is emailed about it, and the chat offers no join.

const JOINED = "jane_cash_waitlist_joined" satisfies AuditEvent;

type Options = { client?: PrismaClient };

// One tap joins; joining again changes nothing. One insert that does nothing when the person is
// already on the list (the table is keyed on the person), so taps at once make one row, and only
// the tap that made it writes the audit row and the event. logAudit can't share the person's
// transaction (it takes a system one), so both follow the insert, as markDiyDone's do. If either
// of them fails the row stays and the tap answers an error; the next tap finds the row and writes
// neither, so that join has no audit row or event, and no "from". Rare, and not retried: who is on
// the list is counted from the table, never from the event. `added` is true only when this call
// made the row.
export async function joinJaneCashWaitlist(
  userId: string,
  { from, client = defaultClient, now = new Date() }: Options & { from: JaneCashFrom; now?: Date },
): Promise<{ added: boolean }> {
  const { count } = await scopedFor(userId, client).janeCashWaitlist.createMany({
    data: [{ userId, joinedAt: now }],
    skipDuplicates: true,
  });
  if (count === 0) return { added: false };
  await logAudit({ type: "user", id: userId }, JOINED, null, { from });
  // track() skips trial people, and the event isn't in POSTHOG_EVENTS: it stays in our own table.
  await track(userId, JOINED, { from });
  return { added: true };
}

// Whether the person is on the list: the card and the plan item show the joined line in place of
// the button once they've joined, and /report's box isn't there any more. Only a read: a page that
// shows the join asks this as it renders, and writes nothing.
export async function onJaneCashWaitlist(
  userId: string,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  return (await scopedFor(userId, client).janeCashWaitlist.count()) > 0;
}

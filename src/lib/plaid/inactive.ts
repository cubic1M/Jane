import { ACTIVITY_EVENTS, INACTIVE_ITEM_DAYS, REMOVAL_WARNING_DAYS } from "@/config/retention";
import { HIDDEN_ITEM_STATUSES } from "@/config/plaid";
import type { PrismaClient } from "@/generated/prisma/client";
import { SYSTEM_ACTOR, logAudit, type AuditActor } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { forgetSince, removeOrphans } from "@/lib/evidence/orphans";
import { forgetPrimer } from "@/lib/jane-agent/primer-cache";
import { sendEmail } from "@/lib/email";
import { appBase } from "@/lib/digest/links";
import { removePlaidItem } from "./remove";
import { log } from "@/lib/log";
import { peopleIn, type OnlyPeople } from "@/lib/only-people";
import { systemDb } from "@/lib/system-db";

const WHY = "Cron: finds inactive people across everyone";

// An old Robinhood connection (the link was removed from the app): its row and what was worked out
// since it arrived go, as the old remover did, and the removal is recorded.
type RemoveRobinhood = (
  userId: string,
  reason: "inactive",
  options: { client?: PrismaClient; actor?: AuditActor },
) => Promise<boolean>;
const removeRobinhoodRows: RemoveRobinhood = async (
  userId,
  reason,
  { client = defaultClient, actor = SYSTEM_ACTOR },
) => {
  const db = scopedFor(userId, client);
  const row = await db.robinhoodConnections.findFirst({ select: { id: true, createdAt: true } });
  forgetPrimer(userId);
  if (!row) {
    await removeOrphans(userId, { client });
    return false;
  }
  await forgetSince(db, row.createdAt, "bank");
  await db.robinhoodConnections.deleteMany({ where: { id: row.id } });
  await removeOrphans(userId, { client });
  await forgetSince(db, row.createdAt, "bank");
  await logAudit(
    actor,
    "robinhood_disconnected",
    { type: "robinhood_connection", id: row.id },
    {
      user_id: userId,
      reason,
      ended_at_robinhood: false,
    },
  );
  return true;
};

// Daily: people who haven't used the app for INACTIVE_ITEM_DAYS lose their Plaid and Robinhood
// connections, with an email REMOVAL_WARNING_DAYS before. Using the app at any point
// after the warning cancels it.

const DAY_MS = 24 * 60 * 60 * 1000;

export type InactiveRun = { warned: number; removed: number; failed: number };

type Person = { lastActive: Date; warnedAt: Date | null };

export const removalWords = (date: Date) =>
  date.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

// Pure: what to do for one person with linked banks today.
export function inactivityStep(person: Person, now: Date): "warn" | "remove" | "none" {
  const quietDays = (now.getTime() - person.lastActive.getTime()) / DAY_MS;
  const warningStands = person.warnedAt !== null && person.warnedAt > person.lastActive;
  if (warningStands) {
    const sinceWarning = (now.getTime() - person.warnedAt!.getTime()) / DAY_MS;
    return sinceWarning >= REMOVAL_WARNING_DAYS && quietDays >= INACTIVE_ITEM_DAYS
      ? "remove"
      : "none";
  }
  return quietDays >= INACTIVE_ITEM_DAYS - REMOVAL_WARNING_DAYS ? "warn" : "none";
}

async function warn(
  email: string,
  removalDate: Date,
  send: typeof sendEmail,
  what = "your linked banks",
) {
  // In words, not "2027-02-07" (beta walk 11-12). UTC, as the removal is counted in days.
  const date = removalWords(removalDate);
  const link = `${appBase()}/report`;
  const text = `You haven't used Jane in a while, so on ${date} we'll disconnect ${what}. That removes their accounts and transactions and what was worked out from them, and while Jane is in beta you may not be able to link them again.\n\nWant to keep them connected? Just open your report: ${link}`;
  if (!process.env.RESEND_API_KEY && process.env.NODE_ENV !== "production") {
    log.dev(`[dev] Email to ${email}: inactivity warning\n${text}`);
    return;
  }
  await send({
    to: email,
    subject: "We'll disconnect your banks soon | Jane",
    text,
    html: `<p>You haven't used Jane in a while, so on ${date} we'll disconnect ${what}. That removes their accounts and transactions and what was worked out from them, and while Jane is in beta you may not be able to link them again.</p><p>Want to keep them connected? <a href="${link}">Open your report</a>.</p>`,
  });
}

// When each person last did anything: an event, or any page they opened (a chip of a page view
// isn't an event, and someone who reads Home every day hasn't stopped using Jane).
async function lastActiveOf(
  ids: string[],
  client: PrismaClient,
): Promise<Map<string, Date | null>> {
  const last = await systemDb(WHY, client).analyticsEvent.groupBy({
    by: ["userId"],
    where: { userId: { in: ids }, name: { in: [...ACTIVITY_EVENTS] } },
    _max: { createdAt: true },
  });
  const seen = await systemDb(WHY, client).session.groupBy({
    by: ["userId"],
    where: { userId: { in: ids } },
    _max: { lastSeenAt: true },
  });
  const lastActive = new Map<string, Date | null>(
    last.map((row) => [row.userId as string, row._max.createdAt]),
  );
  for (const row of seen) {
    const at = row._max.lastSeenAt;
    const before = lastActive.get(row.userId);
    if (at && (!before || at > before)) lastActive.set(row.userId, at);
  }
  return lastActive;
}

export async function runInactiveCleanup({
  client = defaultClient,
  now = new Date(),
  send = sendEmail,
  remove = removePlaidItem,
  removeRobinhood = removeRobinhoodRows,
  userIds,
}: {
  client?: PrismaClient;
  now?: Date;
  send?: typeof sendEmail;
  remove?: typeof removePlaidItem;
  removeRobinhood?: RemoveRobinhood;
} & OnlyPeople = {}): Promise<InactiveRun> {
  // A system job across users: reads who has linked banks and when they were last active.
  const people = await systemDb(WHY, client).user.findMany({
    where: {
      OR: [
        { plaidItems: { some: { status: { notIn: [...HIDDEN_ITEM_STATUSES] } } } },
        { robinhoodConnection: { isNot: null } },
      ],
      ...peopleIn(userIds),
    },
    select: {
      id: true,
      email: true,
      createdAt: true,
      plaidRemovalWarnedAt: true,
      plaidItems: { select: { id: true } },
      robinhoodConnection: { select: { id: true } },
    },
  });
  const lastActive = await lastActiveOf(
    people.map((p) => p.id),
    client,
  );

  const run: InactiveRun = { warned: 0, removed: 0, failed: 0 };
  for (const person of people) {
    const step = inactivityStep(
      {
        lastActive: lastActive.get(person.id) ?? person.createdAt,
        warnedAt: person.plaidRemovalWarnedAt,
      },
      now,
    );
    try {
      if (step === "warn") {
        await warn(
          person.email,
          new Date(now.getTime() + REMOVAL_WARNING_DAYS * DAY_MS),
          send,
          person.plaidItems.length === 0
            ? "your Robinhood connection"
            : person.robinhoodConnection
              ? "your linked banks and Robinhood"
              : "your linked banks",
        );
        await systemDb(WHY, client).user.update({
          where: { id: person.id },
          data: { plaidRemovalWarnedAt: now },
        });
        run.warned += 1;
      } else if (step === "remove") {
        // The first read is minutes old by now (earlier people were warned and removed in turn):
        // someone who has come back since is read again and left alone.
        const fresh = (await lastActiveOf([person.id], client)).get(person.id) ?? person.createdAt;
        if (
          inactivityStep({ lastActive: fresh, warnedAt: person.plaidRemovalWarnedAt }, now) !==
          "remove"
        ) {
          continue;
        }
        for (const item of person.plaidItems) {
          await remove(person.id, item.id, "inactive", { client, actor: SYSTEM_ACTOR });
        }
        if (person.robinhoodConnection) {
          await removeRobinhood(person.id, "inactive", { client, actor: SYSTEM_ACTOR });
        }
        await systemDb(WHY, client).user.update({
          where: { id: person.id },
          data: { plaidRemovalWarnedAt: null },
        });
        run.removed += 1;
      }
    } catch (error) {
      log.error("Inactive cleanup failed", { userId: person.id, error: String(error) });
      run.failed += 1;
    }
  }
  return run;
}

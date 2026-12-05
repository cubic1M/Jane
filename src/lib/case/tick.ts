import { TICK_BUDGET_MS, TICK_JOB_KINDS } from "@/config/jobs";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { runDueJobs } from "@/lib/jobs";
import type { OnlyPeople } from "@/lib/only-people";
import { systemDb } from "@/lib/system-db";

// The clock (/api/cron/tick, every minute once vercel.json schedules it): runs the agent's jobs
// that are due, so a timer or a retry doesn't wait for a daily job. Most minutes have nothing, and then it asks the database one
// question, answered from the queue's index, and stops. Only the agent's kinds: everything else in
// the queue keeps its own times.

export async function tick({
  client = defaultClient,
  now = new Date(),
  userIds,
}: { client?: PrismaClient; now?: Date } & OnlyPeople = {}): Promise<{
  due: boolean;
  done: number;
  retried: number;
  failed: number;
}> {
  // A job left running by a lost runner is due too (its time has passed): the claim below decides
  // whether it has been out long enough to take back.
  const waiting = await systemDb(
    "The clock: whether any agent job is due, across people",
    client,
  ).job.findFirst({
    where: {
      status: { in: ["queued", "running"] },
      runAt: { lte: now },
      kind: { in: [...TICK_JOB_KINDS] },
    },
    select: { id: true },
  });
  if (!waiting) return { due: false, done: 0, retried: 0, failed: 0 };
  const counts = await runDueJobs({
    client,
    now,
    userIds,
    kinds: TICK_JOB_KINDS,
    budgetMs: TICK_BUDGET_MS,
  });
  return { due: true, ...counts };
}

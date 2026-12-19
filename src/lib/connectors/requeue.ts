import { CONNECTOR_STUCK_MINUTES } from "@/config/connectors";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { enqueueJob } from "@/lib/jobs";
import { log } from "@/lib/log";
import { systemDb } from "@/lib/system-db";

// The person's yes writes the move as approved and then queues its job, in two writes
// (answerAction in ./pipeline.ts): a crash between them leaves an approved move that nothing runs.
// This finds such a move once its hold is CONNECTOR_STUCK_MINUTES past and it has no job at all,
// and queues one (docs/connectors.md, "Stranded approvals"). The run checks everything again and
// claims the move from approved, so a second job can never run it twice. Run by the events cron
// (src/app/api/cron/alpaca-events), so nothing runs it while the core's switch is off. Never a
// trial person's: a run would refuse it anyway.

const WHY = "Approved moves whose job was never queued, across people, to queue it";
const MINUTE = 60 * 1000;
const MOVE_JOB = "account_move";

// `userIds`: only those people's moves (tests name their own, as runDueJobs does).
export async function requeueStranded({
  client = defaultClient,
  now = new Date(),
  userIds,
}: { client?: PrismaClient; now?: Date; userIds?: readonly string[] } = {}): Promise<number> {
  const db = systemDb(WHY, client);
  const moves = await db.connectorAction.findMany({
    where: {
      status: "approved",
      runAt: { lt: new Date(now.getTime() - CONNECTOR_STUCK_MINUTES * MINUTE) },
      NOT: { userId: { startsWith: TRIAL_ID_PREFIX } },
      ...(userIds && { userId: { in: [...userIds] } }),
    },
    orderBy: { runAt: "asc" },
    take: 200,
    select: { id: true, userId: true },
  });
  let queued = 0;
  for (const move of moves) {
    const job = await db.job.findFirst({
      where: { kind: MOVE_JOB, payload: { path: ["actionId"], equals: move.id } },
      select: { id: true },
    });
    if (job) continue;
    await enqueueJob(MOVE_JOB, { userId: move.userId, actionId: move.id }, { client, now });
    queued += 1;
  }
  if (queued > 0) log.info("connector_moves_requeued", { count: queued });
  return queued;
}

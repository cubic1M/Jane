import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { runJob, type Handlers } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { agentStep, handleReply, readTakenReply } from "@/lib/agent/run";
import { executeSend } from "@/lib/agent/send";
import { deskReply } from "./desk-job";
import { noNotice, ownedPractice } from "./owner";

// A practice run plays by running the case's own next job at that job's own time, one at a time, so
// "follow up in three days" is a click. It touches only this practice person's jobs; a job runs once
// (the queue's claim takes it only while it is queued), so playing twice does nothing twice.

export type Played =
  | { played: false; why: "not_found" | "nothing_queued" | "its_turn" }
  | { played: true; kind: string; at: Date };

const WHY = "The practice clock runs one practice person's own jobs";

// The jobs of a case, as the diary's clock would run them: with the time of the job as "now".
function handlersAt(now: Date, client: PrismaClient): Handlers {
  return {
    agent_step: (p) =>
      agentStep(p.userId, p.actionId!, {
        client,
        now,
        notify: noNotice,
        timer: p.wakeAt === undefined ? undefined : { wakeAt: p.wakeAt, revision: p.revision ?? 0 },
      }),
    agent_send: (p, attempt) => executeSend(p, attempt, { client, now, notify: noNotice }),
    agent_reply: (p, attempt) => readTakenReply(p, attempt, { client, now, notify: noNotice }),
    agent_simulated_reply: (p) =>
      deskReply(p.userId, p.actionId!, {
        client,
        deliver: (to, mail) => handleReply(to, mail, { client, now, notify: noNotice }),
      }),
  };
}

export async function nextJobOf(practiceId: string, client: PrismaClient = defaultClient) {
  return systemDb(WHY, client).job.findFirst({
    where: { status: "queued", payload: { path: ["userId"], equals: practiceId } },
    orderBy: [{ runAt: "asc" }, { id: "asc" }],
    select: { id: true, kind: true, runAt: true },
  });
}

export async function playNext(
  ownerId: string,
  practiceId: unknown,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<Played> {
  const id = await ownedPractice(ownerId, practiceId, client);
  if (!id) return { played: false, why: "not_found" };
  const action = await scopedFor(id, client).actions.findFirst({
    select: { status: true, agentState: true },
  });
  // The owner's yes or no is theirs: nothing plays until they have given it.
  if (action?.status === "waiting_on_user" && action.agentState === "confirming") {
    return { played: false, why: "its_turn" };
  }
  const job = await nextJobOf(id, client);
  if (!job) return { played: false, why: "nothing_queued" };
  await runJob(job.id, { client, now: job.runAt, handlers: handlersAt(job.runAt, client) });
  return { played: true, kind: job.kind, at: job.runAt };
}

const CAP = 40;

// Plays until the case is over, or it is the owner's turn, or nothing is left.
export async function playToEnd(
  ownerId: string,
  practiceId: unknown,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<{ steps: number }> {
  let steps = 0;
  for (; steps < CAP; steps++) {
    const id = await ownedPractice(ownerId, practiceId, client);
    if (!id) break;
    const action = await scopedFor(id, client).actions.findFirst({
      select: { status: true, agentState: true },
    });
    if (!action || action.status === "done" || action.status === "failed") break;
    if (action.agentState === "handed_off") break;
    const played = await playNext(ownerId, practiceId, { client });
    if (!played.played) break;
  }
  return { steps };
}

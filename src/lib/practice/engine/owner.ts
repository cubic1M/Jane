import type { PrismaClient } from "@/generated/prisma/client";
import { ownerOnOffer } from "@/lib/case/choices";
import type { CaseEvent } from "@/lib/case/events";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { runHeld } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { loadAction, setStatus } from "@/lib/agent/action";
import { executeSend, planSend } from "@/lib/agent/send";
import { ownsPractice } from "../ids";

// The one check behind every page, action and route that takes a practice id: it is a practice id of
// this owner's, and the person exists. Only after it may anything read through scopedFor(practiceId)
// or run a job. A miss is the same for a made-up id, someone else's, a plain trial id and a case
// that was cleared: not found.
export async function ownedPractice(
  ownerId: string | null | undefined,
  practiceId: unknown,
  client: PrismaClient = defaultClient,
): Promise<string | null> {
  if (!ownsPractice(ownerId, practiceId)) return null;
  const id = practiceId as string;
  const there = await systemDb(
    "Whether an owner's practice person still exists",
    client,
  ).user.count({
    where: { id },
  });
  return there > 0 ? id : null;
}

// Nothing a practice case does tells anyone: no status email, ever.
export const noNotice = async () => {};

export type Answered = "done" | "not_found" | "not_waiting";

// The owner's yes or no to the offer waiting for them.
export async function answerOffer(
  ownerId: string,
  practiceId: unknown,
  accepted: boolean,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<Answered> {
  const id = await ownedPractice(ownerId, practiceId, client);
  if (!id) return "not_found";
  const found = await scopedFor(id, client).actions.findFirst({ select: { id: true } });
  const action = found ? await loadAction(id, found.id, client) : null;
  if (!action) return "not_found";
  if (action.status !== "waiting_on_user" || action.agentState !== "confirming")
    return "not_waiting";
  const decision = ownerOnOffer(accepted);
  if (!accepted) {
    const moved = await setStatus(
      id,
      action,
      { type: "offer_decided", accepted: false },
      { agentNextAt: null, userTodo: null },
      { client, now, notify: noNotice },
      { decision },
    );
    return moved ? "done" : "not_waiting";
  }
  const planned = await planSend(
    id,
    action.id,
    {
      event: { type: "offer_decided", accepted: true, at: now } as CaseEvent,
      decision,
      send: "answer",
      practice: "accept",
      data: { userTodo: null },
    },
    { client, now },
  );
  if (!planned) return "not_waiting";
  await runHeld(planned, {
    client,
    now,
    handlers: {
      agent_send: (payload, attempt) =>
        executeSend(payload, attempt, { client, now, notify: noNotice }),
    },
  });
  return "done";
}

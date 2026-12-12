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
// this owner's (the hash in it, and the owner's own id that the case was made with), and the person
// exists with its case. Only after it may anything read through scopedFor(practiceId) or run a job. A
// miss is the same for a made-up id, someone else's, a forged one with the right prefix, a plain trial
// id and a case that was cleared: not found.
export async function ownedPractice(
  ownerId: string | null | undefined,
  practiceId: unknown,
  client: PrismaClient = defaultClient,
): Promise<string | null> {
  if (!ownsPractice(ownerId, practiceId)) return null;
  const id = practiceId as string;
  // The prefix is a hash, so it is not proof alone: the case holds the owner's own id.
  const made = await systemDb("Whose case a practice person is", client).finding.findFirst({
    where: { userId: id, type: "bill_negotiation" },
    select: { evidence: true },
  });
  const evidence = made?.evidence as { practice?: unknown; ownerId?: unknown } | null | undefined;
  return evidence?.practice === 1 && evidence.ownerId === ownerId ? id : null;
}

// Nothing a practice case does tells anyone: no status email, ever.
export const noNotice = async () => {};

export type Answered = "done" | "not_found" | "not_waiting";

// The owner's yes or no to the offer waiting for them. It happens on the case's own clock: the time of
// the case's latest event, so the diary never goes backwards and the next bill is waited for from the
// day of the yes, not from the real day.
export async function answerOffer(
  ownerId: string,
  practiceId: unknown,
  accepted: boolean,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<Answered> {
  const id = await ownedPractice(ownerId, practiceId, client);
  if (!id) return "not_found";
  const found = await scopedFor(id, client).actions.findFirst({ select: { id: true } });
  const action = found ? await loadAction(id, found.id, client) : null;
  if (!action) return "not_found";
  if (action.status !== "waiting_on_user" || action.agentState !== "confirming")
    return "not_waiting";
  const latest = await scopedFor(id, client).caseEvents.findFirst({
    where: { actionId: action.id },
    orderBy: { seq: "desc" },
    select: { createdAt: true },
  });
  const now = latest?.createdAt ?? new Date();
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

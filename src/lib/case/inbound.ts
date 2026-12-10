import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { messageRow, type NewMessage } from "@/lib/agent/action";
import { taken } from "./choices";
import { moveCase, withCase } from "./log";
import { writeJob } from "./outbox";

// What comes in from outside, once. A provider can deliver the same reply or call result twice, or
// twice at once: the delivery has a key, a digest of what it said and who said it, and the log
// takes that key once.

// A digest, never the words: the key is kept in the log.
export const arrivalKey = (kind: "reply" | "call", actionId: string, delivery: string) =>
  `${kind}:${actionId}:${createHash("sha256").update(delivery).digest("hex")}`;

// The key on the event that says the delivery was read and acted on.
export const readKey = (arrival: string) => `read:${arrival}`;

export const isDuplicate = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === "P2002";

export type Taken =
  // This caller's to read: the message as kept, and the job that reads it, held by the caller.
  | { kind: "taken"; messageId: string; job: ReadingJob }
  // This very delivery was logged before, and was acted on or is being.
  | { kind: "again" }
  // The case isn't waiting for a reply.
  | { kind: "busy" };

export type ReadingJob = {
  id: string;
  kind: "agent_reply";
  payload: { userId: string; actionId: string; messageId: string; key: string };
};

// Takes a delivery to be read: the reply kept, the case taken, and the job that reads it, all or
// nothing. The caller reads it at once; if it can't, or is lost on the way, the job is still there.
export function takeReply(
  userId: string,
  actionId: string,
  arrival: string,
  message: NewMessage,
  { client, now }: { client: PrismaClient; now: Date },
): Promise<Taken> {
  return withCase(
    userId,
    actionId,
    async (tx, held): Promise<Taken> => {
      if (!held) return { kind: "busy" };
      const known = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: arrival },
        select: { payload: true },
      });
      const read = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: readKey(arrival) },
        select: { id: true },
      });
      // Seen before and given back unread (the reading failed): it may be taken once more.
      if (read || (known && held.state.agent !== "waiting_reply")) return { kind: "again" };
      if (held.state.agent !== "waiting_reply") return { kind: "busy" };
      const messageId =
        (known?.payload as { messageId?: string } | undefined)?.messageId ??
        (
          await tx.agentMessage.create({
            data: messageRow(userId, actionId, message, null),
            select: { id: true },
          })
        ).id;
      const moved = await moveCase(
        tx,
        held,
        { type: "reply_taken", at: now, channel: "email", messageId },
        {
          ...(known ? {} : { dedupeKey: arrival }),
          decision: taken("email", { again: Boolean(known) }),
        },
      );
      if (!moved) return { kind: "busy" };
      const payload = { userId, actionId, messageId, key: arrival };
      const id = await writeJob(tx, userId, { kind: "agent_reply", payload }, { now, held: true });
      return { kind: "taken", messageId, job: { id, kind: "agent_reply", payload } };
    },
    client,
  );
}

// For the job that reads a reply, running again: whether the message is still its to read, taking
// the case back if it was given back unread. False when it was read, or the case has moved on.
export function holdReply(
  userId: string,
  actionId: string,
  { messageId, key }: { messageId: string; key: string },
  { client, now }: { client: PrismaClient; now: Date },
): Promise<boolean> {
  return withCase(
    userId,
    actionId,
    async (tx, held) => {
      if (!held) return false;
      const read = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: readKey(key) },
        select: { id: true },
      });
      if (read) return false;
      // The last taking or giving back: it is this message's while nothing came after its taking.
      const last = await tx.caseEvent.findFirst({
        where: { userId, actionId, type: { in: ["reply_taken", "reply_released"] } },
        orderBy: { seq: "desc" },
        select: { type: true, payload: true },
      });
      const holds =
        held.state.agent === "working" &&
        last?.type === "reply_taken" &&
        (last.payload as { messageId?: string }).messageId === messageId;
      if (holds) return true;
      return Boolean(
        await moveCase(
          tx,
          held,
          { type: "reply_taken", at: now, channel: "email", messageId },
          { decision: taken("email", { again: true }) },
        ),
      );
    },
    client,
  );
}

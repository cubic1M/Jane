import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import type { CaseEvent } from "./events";
import { moveCase, withCase } from "./log";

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

// Takes a delivery to be acted on. "taken": it is this caller's. "again": this very delivery was
// logged before, and was acted on or is being. "busy": the case isn't waiting for it.
export function takeReply(
  userId: string,
  actionId: string,
  arrival: string,
  event: CaseEvent,
  client: PrismaClient,
): Promise<"taken" | "again" | "busy"> {
  return withCase(
    userId,
    actionId,
    async (tx, held) => {
      if (!held) return "busy" as const;
      const known = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: arrival },
        select: { id: true },
      });
      if (!known) {
        return (await moveCase(tx, held, event, { dedupeKey: arrival })) ? "taken" : "busy";
      }
      const read = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: readKey(arrival) },
        select: { id: true },
      });
      // Seen before and given back unread (the reading failed): it may be taken once more.
      if (!read && (await moveCase(tx, held, event))) return "taken";
      return "again";
    },
    client,
  );
}

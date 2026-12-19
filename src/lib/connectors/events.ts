import { CONNECTOR_EVENT_DAYS } from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { log } from "@/lib/log";
import { systemDb } from "@/lib/system-db";
import { isTrialUser } from "@/lib/trial-ids";
import { applyPartnerEvent, type ConnectorStatus } from "./pipeline";
import type { PartnerEvent } from "./types";

// A partner's events, each applied once (spec step 302): the de-duplication and routing of
// b4adeb942's webhooks.ts, restored without its signature checks, since Alpaca's event streams are
// read by Jane with its key and aren't signed webhooks. Each event id is recorded the first time it
// is applied (connector_webhook_events, kept CONNECTOR_EVENT_DAYS), so a repeat changes nothing. One
// about a move Jane hasn't stored yet is forgotten again, so the next read tries it again. A move is
// moved on only through the pipeline (applyPartnerEvent), for the person whose move it is, never a
// trial person's. Ids and outcomes only: no partner's words are kept.

const WHY = "A partner's events: nobody is signed in, and an event names a move, not a person";
const DAY = 24 * 60 * 60 * 1000;

export type Delivery = "applied" | "repeat" | "not_ready";

type Options = { client?: PrismaClient; now?: Date };

// Records the event once: false when this partner's event id was applied before.
async function firstDelivery(
  connectorId: string,
  eventId: string,
  client: PrismaClient,
  now: Date,
): Promise<boolean> {
  const { count } = await systemDb(WHY, client).connectorWebhookEvent.createMany({
    data: [{ connectorId, eventId: eventId.slice(0, 200), receivedAt: now }],
    skipDuplicates: true,
  });
  await systemDb(WHY, client).connectorWebhookEvent.deleteMany({
    where: { receivedAt: { lt: new Date(now.getTime() - CONNECTOR_EVENT_DAYS * DAY) } },
  });
  return count === 1;
}

const forgetDelivery = (connectorId: string, eventId: string, client: PrismaClient) =>
  systemDb(WHY, client).connectorWebhookEvent.deleteMany({
    where: { connectorId, eventId: eventId.slice(0, 200) },
  });

// Runs `apply` for an event the first time its id is seen. "not_ready" from it, or a throw, takes
// the record off again, so the next read tries the event again instead of taking it for a repeat.
export async function oncePerEvent(
  connectorId: string,
  eventId: string,
  apply: () => Promise<"applied" | "not_ready">,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<Delivery> {
  if (!(await firstDelivery(connectorId, eventId, client, now))) return "repeat";
  let outcome: "applied" | "not_ready";
  try {
    outcome = await apply();
  } catch (error) {
    await forgetDelivery(connectorId, eventId, client);
    throw error;
  }
  if (outcome === "not_ready") await forgetDelivery(connectorId, eventId, client);
  return outcome;
}

// The move a partner's event is about, found by the adapter's reference for it, moved on through
// the pipeline. `outcome` says what the event means for the move as it stands (an ACH return fails
// a transfer still waiting, and reverses one already done), or null for nothing. "not_ready" while
// the move is still running (the partner answered before the run saved its reference); "no_move"
// when no move has the reference, or it is someone else's than `owner`.
export async function moveOn(
  connectorId: string,
  externalRef: string,
  outcome: (status: ConnectorStatus) => PartnerEvent | null,
  { client = defaultClient, now = new Date(), owner }: Options & { owner: string },
): Promise<"applied" | "not_ready" | "no_move"> {
  const move = await systemDb(WHY, client).connectorAction.findUnique({
    where: { connectorId_externalRef: { connectorId, externalRef } },
    select: { id: true, userId: true, status: true },
  });
  if (!move) return "no_move";
  if (move.userId !== owner || isTrialUser(move.userId)) {
    log.error("A partner's event named a move that isn't its account's", { connectorId });
    return "no_move";
  }
  if (move.status === "running") return "not_ready";
  const event = outcome(move.status as ConnectorStatus);
  if (event) await applyPartnerEvent(move.userId, move.id, event, { client, now });
  return "applied";
}

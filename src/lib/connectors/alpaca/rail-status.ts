import {
  ALPACA,
  ALPACA_ADAPTERS,
  ALPACA_STREAMS,
  CONNECTOR_STUCK_MINUTES,
  type AlpacaStream,
} from "@/config/connectors";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { cursorKey } from "./events";

// Alpaca's sandbox rail on /admin/connectors (spec step 302): whether its two keys are set (names
// only, never a value), when each event stream was last read and the time of the last event it
// applied, the three adapters' moves stuck in running and those waiting on Alpaca, and the transfers
// that didn't go through or came back: refused when released (act_failed), rejected, canceled or
// expired on Alpaca's side while waiting (partner_failed, by its events), or returned after
// COMPLETE (reversed). Ids, amounts, times and Jane's own notes only; never an id of Alpaca's, which
// are in no move's row. Trial people never reach Alpaca, and are in none of this either.

const WHY =
  "Admin's view of Alpaca's sandbox rail: counts and times across people, behind the admin gate";
const ADAPTERS = Object.values(ALPACA_ADAPTERS);
const NOT_TRIAL = { NOT: { userId: { startsWith: TRIAL_ID_PREFIX } } };
const MINUTE = 60 * 1000;
const STREAMS = Object.keys(ALPACA_STREAMS) as AlpacaStream[];

export type AlpacaRailStatus = {
  keys: { name: string; set: boolean }[];
  // When each stream was last read and how long ago (whole minutes), and its last event's time.
  streams: {
    stream: AlpacaStream;
    readAt: Date | null;
    minutesSinceRead: number | null;
    eventAt: Date | null;
  }[];
  stuck: number;
  waiting: number;
  bounced: {
    id: string;
    kind: string;
    amountCents: number;
    status: string;
    note: string | null;
    at: Date;
  }[];
};

export async function alpacaRailStatus({
  client = defaultClient,
  env,
  now = new Date(),
}: {
  client?: PrismaClient;
  env: Record<string, string | undefined>;
  now?: Date;
}): Promise<AlpacaRailStatus> {
  const db = systemDb(WHY, client);
  const [cursors, stuck, waiting, bounced] = await Promise.all([
    db.connectorEventCursor.findMany({
      where: { stream: { in: STREAMS.map(cursorKey) } },
      select: { stream: true, readAt: true, eventAt: true },
    }),
    db.connectorAction.count({
      where: {
        connectorId: { in: ADAPTERS },
        status: "running",
        updatedAt: { lt: new Date(now.getTime() - CONNECTOR_STUCK_MINUTES * MINUTE) },
        ...NOT_TRIAL,
      },
    }),
    db.connectorAction.count({
      where: { connectorId: { in: ADAPTERS }, status: "partner_pending", ...NOT_TRIAL },
    }),
    db.connectorAction.findMany({
      where: {
        connectorId: ALPACA_ADAPTERS.funding,
        kind: { in: ["deposit", "withdraw"] },
        OR: [
          { status: "reversed" },
          { status: "failed", reason: { in: ["act_failed", "partner_failed"] } },
        ],
        ...NOT_TRIAL,
      },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: {
        id: true,
        kind: true,
        amountCents: true,
        status: true,
        note: true,
        updatedAt: true,
      },
    }),
  ]);
  return {
    keys: [ALPACA.keyEnv, ALPACA.secretEnv].map((name) => ({
      name,
      set: Boolean(env[name]?.trim()),
    })),
    streams: STREAMS.map((stream) => {
      const row = cursors.find((c) => c.stream === cursorKey(stream));
      const readAt = row?.readAt ?? null;
      return {
        stream,
        readAt,
        minutesSinceRead: readAt ? Math.floor((now.getTime() - readAt.getTime()) / MINUTE) : null,
        eventAt: row?.eventAt ?? null,
      };
    }),
    stuck,
    waiting,
    bounced: bounced.map(({ updatedAt, ...row }) => ({ ...row, at: updatedAt })),
  };
}

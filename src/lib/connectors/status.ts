import { GRANT_CONNECTOR_ID } from "@/config/connectors";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { freshSwitches } from "@/lib/ops-switches";
import { systemDb } from "@/lib/system-db";
import { alpacaRailStatus, type AlpacaRailStatus } from "./alpaca/rail-status";
import { allConnectors, whyUnavailable, type Unavailable } from "./registry";

// The admin's view of every adapter (/admin/connectors): who it's open to by the same locks the app
// uses (a trial person, a sample person, a real person), whether its key names are set (names only,
// never a value), how many people have it allowed, its last move and its last failure across
// everyone but trial people; how many live AI grants there are, by AI; and Alpaca's sandbox rail
// (step 302, ./alpaca/rail-status.ts). Counts, names, times, and for Alpaca's rail Jane's move ids,
// amounts and notes. Reverses part of Lean cut 8 (#2473) by the founders' decision of 2026-12-18.

const WHY =
  "Admin connector status: counts and times across people, behind ADMIN_EMAILS and two-factor";

// Trial people (ids starting TRIAL_ID_PREFIX) are in no analytics or metrics (CLAUDE.md), so they're
// in none of this view's counts and times, as on every other admin view. A twin is the one adapter
// open to them (step 300's practice twin): without this, every Try Jane visit that allowed it would
// count as a person who did, and its moves as the twin's last move and last failure. Showing a Try
// Jane visit's failure here for ops would be the founders' exception to make (docs/connectors.md).
const NOT_TRIAL = { NOT: { userId: { startsWith: TRIAL_ID_PREFIX } } };

export type AdapterStatus = {
  id: string;
  name: string;
  reach: "none" | "sandbox" | "real";
  // Who it's open to now: null when open, else why not (whyUnavailable's reason).
  trialPeople: Unavailable | null;
  samplePeople: Unavailable | null;
  realPeople: Unavailable | null;
  // Its partner's key names, set or missing; empty for a twin.
  keys: { name: string; set: boolean }[];
  // People whose consent to it is current.
  allowed: number;
  lastMove: Date | null;
  lastFailure: { at: Date; reason: string } | null;
};

export type ConnectorStatusView = {
  adapters: AdapterStatus[];
  // Live AI grants (not revoked, not expired), by AI.
  grants: { grantee: string; live: number }[];
  // Alpaca's sandbox rail, shown whether or not its adapters are registered.
  alpaca: AlpacaRailStatus;
};

export async function connectorStatus({
  client = defaultClient,
  env = process.env,
  now = new Date(),
}: {
  client?: PrismaClient;
  env?: Record<string, string | undefined>;
  now?: Date;
} = {}): Promise<ConnectorStatusView> {
  const db = systemDb(WHY, client);
  const [consents, grants, moves, failures, alpaca] = await Promise.all([
    db.connectorConsent.groupBy({
      by: ["connectorId"],
      where: { kind: "connector", revokedAt: null, ...NOT_TRIAL },
      _count: { _all: true },
    }),
    // grantAccess refuses a trial person; a row written around it isn't counted either.
    db.connectorConsent.groupBy({
      by: ["grantee"],
      where: {
        kind: "grant",
        connectorId: GRANT_CONNECTOR_ID,
        revokedAt: null,
        expiresAt: { gt: now },
        ...NOT_TRIAL,
      },
      _count: { _all: true },
    }),
    db.connectorAction.groupBy({
      by: ["connectorId"],
      where: NOT_TRIAL,
      _max: { createdAt: true },
    }),
    db.connectorAction.findMany({
      where: { status: { in: ["failed", "refused"] }, ...NOT_TRIAL },
      orderBy: { updatedAt: "desc" },
      distinct: ["connectorId"],
      take: 500,
      select: { connectorId: true, reason: true, updatedAt: true },
    }),
    alpacaRailStatus({ client, env, now }),
  ]);
  // The kill switch thrown from /admin/health (the ops store) shows here as it applies in the app.
  await freshSwitches({ client });
  const adapters = allConnectors().map((c) => {
    const failure = failures.find((f) => f.connectorId === c.id);
    return {
      id: c.id,
      name: c.name,
      reach: c.reach,
      trialPeople: whyUnavailable(c, { userId: "trial_status", sampleData: true }, env),
      samplePeople: whyUnavailable(c, { userId: "status_sample", sampleData: true }, env),
      realPeople: whyUnavailable(c, { userId: "status_real", sampleData: false }, env),
      keys: (c.keys ?? []).map((name) => ({ name, set: Boolean(env[name]?.trim()) })),
      allowed: consents.find((row) => row.connectorId === c.id)?._count._all ?? 0,
      lastMove: moves.find((row) => row.connectorId === c.id)?._max.createdAt ?? null,
      lastFailure: failure ? { at: failure.updatedAt, reason: failure.reason ?? "failed" } : null,
    };
  });
  return {
    adapters,
    grants: grants.flatMap((row) =>
      row.grantee ? [{ grantee: row.grantee, live: row._count._all }] : [],
    ),
    alpaca,
  };
}

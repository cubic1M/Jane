import { createHash } from "node:crypto";
import {
  CONNECTOR_ACTION_CAP_CENTS,
  CONNECTOR_DAILY_ACTIONS,
  CONNECTOR_DAILY_CENTS,
  CONSENT_SCOPES,
  EXACT_TEXT_SCOPES,
  GRANT_CONNECTOR_ID,
  isConsentScope,
  type ConsentScope,
} from "@/config/connectors";
import type { PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { logAudit, type AuditActor, type AuditTarget } from "@/lib/audit";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { currentRequestDetails } from "@/lib/request-details";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor, type PersonTx } from "@/lib/db-scoped";
import { freshSwitches } from "@/lib/ops-switches";
import { systemTransaction, type SystemTx } from "@/lib/system-db";
import { isTrialUser } from "@/lib/trial-ids";
import { allConnectors, connectorById, coreOn, whyUnavailable, type Unavailable } from "./registry";
import type { Connector } from "./types";

// The consent record (spec step 309, docs/connectors.md): every permission on a person's account in
// connector_consents, told apart by kind. Here: a person's consent to an adapter ("connector") and an
// AI's grant ("grant"); a partner's agreements and step 301's opt-in are their steps'. Nothing runs
// through an adapter unless the person's current consent covers every scope it needs
// (consentCovers), and an AI's proposal also needs that AI's live grant (liveGrant). A new grant is a
// new row and stamps the old one "replaced"; revoking stamps it "revoked", writes its audit row
// first and cancels what hasn't run, all in one change. Rows only ever gain revoked_at and a reason,
// and leave only with the person. Revoking works whatever the switches say. One of a person's
// permission changes runs at a time (oneWriter), and the pipeline reads under the same lock just
// before it writes a plan, takes a yes or acts. /settings/connections shows all of it.
// Reverses part of Lean cut 8 (#2473) by the founders' decision of 2026-12-18; the vault, reading
// and forgetting aren't restored.

export class ConsentError extends Error {
  constructor(readonly reason: "unknown" | "scopes" | "needs_text" | "bad_grant" | Unavailable) {
    super(
      reason === "unknown"
        ? "Jane doesn't know that connection."
        : reason === "scopes"
          ? "That isn't something this connection asks for."
          : reason === "needs_text"
            ? "That needs its approved wording first."
            : reason === "bad_grant"
              ? "That permission's limits or end date don't hold together."
              : "Jane can't use that connection for you yet.",
    );
    this.name = "ConsentError";
  }
}

type Options = { client?: PrismaClient; now?: Date };

const ADAPTER = "connector";
const GRANT = "grant";
// What hasn't run yet, and so stops when its consent or grant goes.
const NOT_RUN = ["awaiting_yes", "approved"];

const person = (userId: string): AuditActor => ({ type: "user", id: userId });
const them = (userId: string): AuditTarget => ({ type: "user", id: userId });

// One writer of a person's consent record at a time: a Postgres advisory lock taken first in the
// transaction that adds a row, and held until it ends. Without it two taps at once each stamped
// the other's rows in no fixed order, which Postgres sometimes ended as a deadlock (the tap
// failed), or each committed without seeing the other and both stayed current.
const lockName = (userId: string) => `connector-consents:${userId}`;
const oneWriter = (tx: PersonTx, userId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName(userId)}, 0))`;
// The same lock from the system's side: a revoke, whose audit row only the system can write.
const oneWriterAsSystem = (tx: SystemTx, userId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockName(userId)}, 0))`;

// The pipeline's last look (./pipeline.ts) before it writes a plan, takes a yes or hands the
// adapter its grant: under the same lock, so a revoke, a new grant or another yes of this person's
// has either landed before it reads or waits until it's done. `run` uses `tx` alone: a second
// connection asked for while the lock is held is how a busy pool stops for good.
export const lockedPermissions = <T>(
  userId: string,
  run: (tx: PersonTx) => Promise<T>,
  client: PrismaClient = defaultClient,
): Promise<T> =>
  personTransaction(
    userId,
    async (tx) => {
      await oneWriter(tx, userId);
      return run(tx);
    },
    client,
  );

// The connector, if this person may use it now.
export async function usableConnector(
  userId: string,
  connectorId: string,
  { client = defaultClient }: Options = {},
): Promise<Connector> {
  const connector = connectorById(connectorId);
  if (!connector) throw new ConsentError("unknown");
  const sampleData = await onSampleDataOnly(userId, { client });
  // The kill switch may have been thrown from /admin/health (the ops store), not the environment.
  await freshSwitches({ client });
  const why = whyUnavailable(connector, { userId, sampleData });
  if (why) throw new ConsentError(why);
  return connector;
}

// The words for one scope, as the person sees them on the card and as the record keeps them: ours,
// or for a legal scope the connector's approved text with its version. Null if a legal scope has no
// approved text, or text with no version.
function scopeWords(connector: Pick<Connector, "consentText">, scope: ConsentScope): string | null {
  if (!EXACT_TEXT_SCOPES.includes(scope)) return CONSENT_SCOPES[scope];
  const approved = connector.consentText?.[scope];
  const text = approved?.text.trim();
  const version = approved?.version.trim();
  // Both or nothing: text with no version isn't the wording anyone approved.
  return text && version ? `${text} (version ${version})` : null;
}

// What the person is shown and agrees to, one line per scope (scopeWords). Null if a legal scope
// has no approved text.
export function consentWords(
  connector: Pick<Connector, "name" | "consentText">,
  scopes: readonly ConsentScope[],
): string | null {
  const lines = [`${connector.name} may:`];
  for (const scope of scopes) {
    const words = scopeWords(connector, scope);
    if (words === null) return null;
    lines.push(`- ${words}`);
  }
  return lines.join("\n");
}

const versionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export async function grantConsent(
  userId: string,
  connectorId: string,
  scopes: readonly string[],
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const connector = await usableConnector(userId, connectorId, { client });
  const asked = [...new Set(scopes)];
  if (
    asked.length === 0 ||
    !asked.every((scope) => isConsentScope(scope) && connector.scopes.includes(scope))
  ) {
    throw new ConsentError("scopes");
  }
  const shownText = consentWords(connector, asked as ConsentScope[]);
  // A legal scope needs its approved text: without it, there is nothing the person could agree to.
  if (shownText === null) throw new ConsentError("needs_text");
  const textVersion = versionOf(shownText);
  const { ip, user_agent: userAgent } = await currentRequestDetails();
  // One current consent per adapter: the new one replaces the old, which stays as history. Both
  // writes are one change, so a failed insert leaves the old one in force, and one at a time for a
  // person (oneWriter), so two taps at once leave one current row.
  const replaced = { revokedAt: now, revokedReason: "replaced" };
  await personTransaction(
    userId,
    async (tx) => {
      await oneWriter(tx, userId);
      await tx.connectorConsent.updateMany({
        where: { userId, connectorId, kind: ADAPTER, revokedAt: null },
        data: replaced,
      });
      await tx.connectorConsent.create({
        data: {
          userId,
          connectorId,
          kind: ADAPTER,
          scopes: asked,
          grantedAt: now,
          shownText,
          textVersion,
          ip,
          userAgent,
        },
      });
    },
    client,
  );
  await logAudit(person(userId), "connector_consent_granted", them(userId), {
    kind: ADAPTER,
    connector: connectorId,
    scopes: asked.join(","),
    text_version: textVersion,
  });
  await track(userId, "connector_consent_granted", {
    kind: ADAPTER,
    connector: connectorId,
    scopes: asked.length,
  });
}

// Why a revoke goes through the system's door, though every row is one person's: the audit row
// is the system's to write, and it lands with the rest or not at all.
const WHY =
  "Taking a permission back is one change: its audit row, the stamp and the moves it stops land together";

// Revokes the current consent to an adapter, and cancels what hasn't run through it. True if there
// was one to revoke. One change, one at a time for a person (oneWriterAsSystem): the audit row
// first, the stamp, the cancelled moves, all or none, so no plan, yes or run of theirs reads the
// consent half taken back. Every filter names the person: it is the system's transaction only
// because the audit row is the system's to write.
export async function revokeConsent(
  userId: string,
  connectorId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<boolean> {
  const current = { userId, connectorId, kind: ADAPTER, revokedAt: null };
  const had = await systemTransaction(
    WHY,
    async (tx) => {
      await oneWriterAsSystem(tx, userId);
      const active = await tx.connectorConsent.count({ where: current });
      // The record first, in the same change: no revocation without its audit row.
      if (active > 0) {
        await logAudit(
          person(userId),
          "connector_consent_revoked",
          them(userId),
          { kind: ADAPTER, connector: connectorId },
          { tx },
        );
      }
      await tx.connectorConsent.updateMany({
        where: current,
        data: { revokedAt: now, revokedReason: "revoked" },
      });
      // Anything not yet run through it stops too (the pipeline reads the consent again, under
      // the same lock, as the last thing before acting).
      await tx.connectorAction.updateMany({
        where: { userId, connectorId, status: { in: NOT_RUN } },
        data: { status: "cancelled", reason: "consent_revoked", finishedAt: now },
      });
      return active > 0;
    },
    client,
  );
  if (!had) return false;
  await track(userId, "connector_consent_revoked", { kind: ADAPTER, connector: connectorId });
  return true;
}

// The person's current consent to an adapter: its scopes and id, or null with none.
async function currentConsent(userId: string, connectorId: string, client: PrismaClient) {
  return scopedFor(userId, client).connectorConsents.findFirst({
    where: { connectorId, kind: ADAPTER, revokedAt: null },
    orderBy: [{ grantedAt: "desc" }, { id: "desc" }],
    select: { id: true, scopes: true },
  });
}

// The same inside lockedPermissions: the current consent's id if it covers every scope the adapter
// needs (kept on a move as the consent its yes was given under), else null.
export async function coveringConsentIn(
  tx: PersonTx,
  userId: string,
  connector: Pick<Connector, "id" | "scopes">,
): Promise<string | null> {
  const row = await tx.connectorConsent.findFirst({
    where: { userId, connectorId: connector.id, kind: ADAPTER, revokedAt: null },
    orderBy: [{ grantedAt: "desc" }, { id: "desc" }],
    select: { id: true, scopes: true },
  });
  return row && connector.scopes.every((scope) => row.scopes.includes(scope)) ? row.id : null;
}

// The scopes the person's current consent gives, or null with none.
export async function currentScopes(
  userId: string,
  connectorId: string,
  { client = defaultClient }: Options = {},
): Promise<ConsentScope[] | null> {
  const row = await currentConsent(userId, connectorId, client);
  return row ? row.scopes.filter(isConsentScope) : null;
}

export async function consentCovers(
  userId: string,
  connector: Pick<Connector, "id" | "scopes">,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  const scopes = await currentScopes(userId, connector.id, { client });
  return scopes !== null && connector.scopes.every((scope) => scopes.includes(scope));
}

// --- An AI's grant ------------------------------------------------------------------------------

// What an AI may do on the person's account, and its own limits (which only narrow the pipeline's
// caps; null keeps the cap) until when. One current grant per person and AI.
export type GrantTerms = {
  // The AI, by its client's host (step 307), or "jane" for Jane's own agent.
  grantee: string;
  scopes: readonly string[];
  maxMoveCents: number | null;
  maxDayCents: number | null;
  maxMovesPerDay: number | null;
  expiresAt: Date;
};

// The words the person was shown for the grant, as Cameron approved them, with their version.
// Jane writes none of them (step 307's grant screen).
export type ApprovedWords = { version: string; text: string };

const GRANTEE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
// The most a limit's column holds (a Postgres integer): anything above is refused here, not by a
// failed insert. Far above the pipeline's caps, which the limits only narrow.
const LIMIT_MAX = 2_147_483_647;
const isLimit = (value: unknown) =>
  value === null ||
  (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= LIMIT_MAX);

// Grants an AI what the terms say, replacing that AI's current grant. Returns the new grant's id.
export async function grantAccess(
  userId: string,
  terms: GrantTerms,
  approved: ApprovedWords | null,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<string> {
  // Who it is comes first, as in whyUnavailable: a trial person gets no grant, whatever is on.
  if (isTrialUser(userId)) throw new ConsentError("trial");
  if (!coreOn()) throw new ConsentError("off");
  const grantee = terms.grantee.trim().toLowerCase();
  const scopes = [...new Set(terms.scopes)];
  if (
    scopes.length === 0 ||
    !scopes.every((scope) => isConsentScope(scope) && !EXACT_TEXT_SCOPES.includes(scope))
  ) {
    throw new ConsentError("scopes");
  }
  // Without the approved words there is nothing the person could have agreed to.
  const text = approved?.text.trim() ?? "";
  const version = approved?.version.trim() ?? "";
  if (!text || !version) throw new ConsentError("needs_text");
  const expires = terms.expiresAt;
  if (
    !GRANTEE.test(grantee) ||
    !(expires instanceof Date) ||
    !(expires.getTime() > now.getTime()) ||
    ![terms.maxMoveCents, terms.maxDayCents, terms.maxMovesPerDay].every(isLimit)
  ) {
    throw new ConsentError("bad_grant");
  }
  const { ip, user_agent: userAgent } = await currentRequestDetails();
  const replaced = { revokedAt: now, revokedReason: "replaced" };
  // One current grant per AI, as with an adapter's consent: the old one stays as history, and what
  // its terms proposed that hasn't run was proposed under them, so it stops in the same change.
  // One at a time for a person (oneWriter): of two taps at once the later replaces the earlier,
  // whose id then reads as replaced and refuses like any revoked grant.
  const id = await personTransaction(
    userId,
    async (tx) => {
      await oneWriter(tx, userId);
      const current = { userId, kind: GRANT, grantee, revokedAt: null };
      const before = await tx.connectorConsent.findMany({ where: current, select: { id: true } });
      await tx.connectorConsent.updateMany({ where: current, data: replaced });
      if (before.length > 0) {
        await tx.connectorAction.updateMany({
          where: { userId, grantId: { in: before.map((row) => row.id) }, status: { in: NOT_RUN } },
          data: { status: "cancelled", reason: "grant_replaced", finishedAt: now },
        });
      }
      const made = await tx.connectorConsent.create({
        data: {
          userId,
          connectorId: GRANT_CONNECTOR_ID,
          kind: GRANT,
          grantee,
          scopes,
          grantedAt: now,
          shownText: text,
          textVersion: version,
          ip,
          userAgent,
          maxMoveCents: terms.maxMoveCents,
          maxDayCents: terms.maxDayCents,
          maxMovesPerDay: terms.maxMovesPerDay,
          expiresAt: expires,
        },
        select: { id: true },
      });
      return made.id;
    },
    client,
  );
  await logAudit(person(userId), "connector_consent_granted", them(userId), {
    kind: GRANT,
    grantee,
    scopes: scopes.join(","),
    text_version: version,
  });
  await track(userId, "connector_consent_granted", { kind: GRANT, grantee, scopes: scopes.length });
  return id;
}

export type GrantProblem = "no_grant" | "grant_revoked" | "grant_expired";

export type LiveGrant = {
  id: string;
  grantee: string;
  scopes: ConsentScope[];
  maxMoveCents: number | null;
  maxDayCents: number | null;
  maxMovesPerDay: number | null;
  expiresAt: Date;
};

const GRANT_SELECT = {
  id: true,
  grantee: true,
  scopes: true,
  revokedAt: true,
  expiresAt: true,
  maxMoveCents: true,
  maxDayCents: true,
  maxMovesPerDay: true,
} as const;

type GrantRecord = Omit<LiveGrant, "grantee" | "scopes" | "expiresAt"> & {
  grantee: string | null;
  scopes: string[];
  revokedAt: Date | null;
  expiresAt: Date | null;
};

function readGrant(
  row: GrantRecord | null,
  grantee: string | undefined,
  now: Date,
): LiveGrant | GrantProblem {
  if (!row?.grantee || (grantee !== undefined && row.grantee !== grantee)) return "no_grant";
  if (row.revokedAt !== null) return "grant_revoked";
  if (row.expiresAt === null || row.expiresAt <= now) return "grant_expired";
  return {
    id: row.id,
    grantee: row.grantee,
    scopes: row.scopes.filter(isConsentScope),
    maxMoveCents: row.maxMoveCents,
    maxDayCents: row.maxDayCents,
    maxMovesPerDay: row.maxMovesPerDay,
    expiresAt: row.expiresAt,
  };
}

// The person's own grant by its id, if it's live now (and, given `grantee`, that AI's), or why not.
// Read through the person's scope, so another person's grant is never found.
export async function liveGrant(
  userId: string,
  grantId: string,
  { grantee, client = defaultClient, now = new Date() }: Options & { grantee?: string } = {},
): Promise<LiveGrant | GrantProblem> {
  const row = await scopedFor(userId, client).connectorConsents.findFirst({
    where: { id: grantId, kind: GRANT },
    select: GRANT_SELECT,
  });
  return readGrant(row, grantee, now);
}

// The same inside lockedPermissions.
export async function liveGrantIn(
  tx: PersonTx,
  userId: string,
  grantId: string,
  { grantee, now }: { grantee?: string; now: Date },
): Promise<LiveGrant | GrantProblem> {
  const row = await tx.connectorConsent.findFirst({
    where: { userId, id: grantId, kind: GRANT },
    select: GRANT_SELECT,
  });
  return readGrant(row, grantee, now);
}

// Revokes an AI's grant at once, and cancels what it proposed that hasn't run. True if it was live.
// One change, as with an adapter's consent (revokeConsent).
export async function revokeGrant(
  userId: string,
  grantId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<boolean> {
  const current = { userId, id: grantId, kind: GRANT, revokedAt: null };
  const active = await systemTransaction(
    WHY,
    async (tx) => {
      await oneWriterAsSystem(tx, userId);
      const live = await tx.connectorConsent.findFirst({
        where: current,
        select: { grantee: true },
      });
      // The record first, in the same change.
      if (live) {
        await logAudit(
          person(userId),
          "connector_consent_revoked",
          them(userId),
          { kind: GRANT, grantee: live.grantee },
          { tx },
        );
      }
      await tx.connectorConsent.updateMany({
        where: current,
        data: { revokedAt: now, revokedReason: "revoked" },
      });
      // What it proposed that hasn't run stops even if the grant had already ended some other way.
      await tx.connectorAction.updateMany({
        where: { userId, grantId, status: { in: NOT_RUN } },
        data: { status: "cancelled", reason: "grant_revoked", finishedAt: now },
      });
      return live;
    },
    client,
  );
  if (!active) return false;
  await track(userId, "connector_consent_revoked", { kind: GRANT, grantee: active.grantee });
  return true;
}

// --- Settings › Who can act on your account -----------------------------------------------------

type ScopeLine = { scope: string; label: string };

const scopeLines = (scopes: readonly string[]): ScopeLine[] =>
  scopes.map((scope) => ({
    scope,
    label: isConsentScope(scope) ? CONSENT_SCOPES[scope] : scope,
  }));

export type ConsentRow = {
  id: string;
  connectorId: string;
  connectorName: string;
  scopes: ScopeLine[];
  grantedAt: Date;
  // Word for word what they agreed to; null on rows from before it was kept.
  shownText: string | null;
  // When a move was last approved under it; null when none has been.
  lastUsedAt: Date | null;
};

export type GrantRow = {
  id: string;
  grantee: string;
  scopes: ScopeLine[];
  grantedAt: Date;
  shownText: string | null;
  expiresAt: Date | null;
  expired: boolean;
  // Its own limits narrowed by the caps: what it may really propose.
  limits: { perMoveCents: number; perDayCents: number; movesPerDay: number };
  // When it last proposed a move; null when it never has.
  lastUsedAt: Date | null;
};

type PastRow = {
  id: string;
  name: string;
  grantedAt: Date;
  revokedAt: Date;
  // Taken back by the person, or replaced by new terms (a new row). Old rows have no reason.
  replaced: boolean;
  shownText: string | null;
};

export type ConnectionsView = {
  // Whether the core is on here: allowing an adapter and saying yes need it, revoking and
  // cancelling never do.
  on: boolean;
  // Adapters this person may use and hasn't consented to (only while the core is on).
  available: { id: string; name: string; scopes: ScopeLine[] }[];
  current: ConsentRow[];
  grants: GrantRow[];
  past: PastRow[];
};

const narrowed = (cap: number, limit: number | null) =>
  limit === null ? cap : Math.min(cap, limit);

export async function connectionsView(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<ConnectionsView> {
  const db = scopedFor(userId, client);
  const rows = await db.connectorConsents.findMany({
    where: { kind: { in: [ADAPTER, GRANT] } },
    orderBy: [{ grantedAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      kind: true,
      connectorId: true,
      grantee: true,
      scopes: true,
      grantedAt: true,
      revokedAt: true,
      revokedReason: true,
      shownText: true,
      expiresAt: true,
      maxMoveCents: true,
      maxDayCents: true,
      maxMovesPerDay: true,
    },
  });
  const live = rows.filter((row) => row.revokedAt === null);
  const liveIds = (kind: string) => live.filter((row) => row.kind === kind).map((row) => row.id);
  // The newest move under each live consent (approved under it) and grant (proposed under it).
  const [approvedUnder, proposedUnder] = await Promise.all([
    db.connectorActions.findMany({
      where: { consentId: { in: liveIds(ADAPTER) } },
      orderBy: { approvedAt: "desc" },
      distinct: ["consentId"],
      select: { consentId: true, approvedAt: true, createdAt: true },
    }),
    db.connectorActions.findMany({
      where: { grantId: { in: liveIds(GRANT) } },
      orderBy: { createdAt: "desc" },
      distinct: ["grantId"],
      select: { grantId: true, createdAt: true },
    }),
  ]);
  const usedAt = new Map<string, Date>();
  for (const move of approvedUnder) {
    if (move.consentId) usedAt.set(move.consentId, move.approvedAt ?? move.createdAt);
  }
  for (const move of proposedUnder) if (move.grantId) usedAt.set(move.grantId, move.createdAt);

  const nameOf = (row: (typeof rows)[number]) =>
    row.kind === GRANT
      ? (row.grantee ?? "An AI")
      : (connectorById(row.connectorId)?.name ?? row.connectorId);
  const current: ConsentRow[] = live
    .filter((row) => row.kind === ADAPTER)
    .map((row) => ({
      id: row.id,
      connectorId: row.connectorId,
      connectorName: nameOf(row),
      scopes: scopeLines(row.scopes),
      grantedAt: row.grantedAt,
      shownText: row.shownText,
      lastUsedAt: usedAt.get(row.id) ?? null,
    }));
  const grants: GrantRow[] = live
    .filter((row) => row.kind === GRANT)
    .map((row) => ({
      id: row.id,
      grantee: nameOf(row),
      scopes: scopeLines(row.scopes),
      grantedAt: row.grantedAt,
      shownText: row.shownText,
      expiresAt: row.expiresAt,
      expired: row.expiresAt === null || row.expiresAt <= now,
      limits: {
        perMoveCents: narrowed(CONNECTOR_ACTION_CAP_CENTS, row.maxMoveCents),
        perDayCents: narrowed(CONNECTOR_DAILY_CENTS, row.maxDayCents),
        movesPerDay: narrowed(CONNECTOR_DAILY_ACTIONS, row.maxMovesPerDay),
      },
      lastUsedAt: usedAt.get(row.id) ?? null,
    }));
  const past: PastRow[] = rows.flatMap((row) =>
    row.revokedAt === null
      ? []
      : [
          {
            id: row.id,
            name: nameOf(row),
            grantedAt: row.grantedAt,
            revokedAt: row.revokedAt,
            replaced: row.revokedReason === "replaced",
            shownText: row.shownText,
          },
        ],
  );

  const on = coreOn();
  const adapters = on ? allConnectors() : [];
  const consented = new Set(current.map((row) => row.connectorId));
  // Each scope in the words the record will keep (scopeWords), so what's stored as shown is what
  // was shown; one whose legal text isn't approved yet can't be agreed to, so it isn't offered.
  const sampleData = adapters.length > 0 ? await onSampleDataOnly(userId, { client }) : false;
  // As in usableConnector: a kill switch thrown in the ops store counts here too.
  if (adapters.length > 0) await freshSwitches({ client });
  const available = adapters
    .filter(
      (c) =>
        !consented.has(c.id) &&
        whyUnavailable(c, { userId, sampleData }) === null &&
        consentWords(c, c.scopes) !== null,
    )
    .map((c) => ({
      id: c.id,
      name: c.name,
      scopes: c.scopes.map((scope) => ({ scope, label: scopeWords(c, scope) ?? "" })),
    }));
  return { on, available, current, grants, past };
}

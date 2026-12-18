import { createHash } from "node:crypto";
import {
  CONNECTOR_ACTION_CAP_CENTS,
  CONNECTOR_DAILY_ACTIONS,
  CONNECTOR_DAILY_CENTS,
  CONNECTOR_HOLD_MINUTES,
  CONNECTOR_PLAN_HOURS,
} from "@/config/connectors";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR, type AuditActor, type AuditEvent } from "@/lib/audit";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { db as defaultClient } from "@/lib/db";
import { scopedFor, type PersonTx, type ScopedDb } from "@/lib/db-scoped";
import { enqueueJob } from "@/lib/jobs";
import { log } from "@/lib/log";
import { freshSwitches } from "@/lib/ops-switches";
import { todayFor } from "@/lib/today";
import {
  consentCovers,
  coveringConsentIn,
  liveGrant,
  liveGrantIn,
  lockedPermissions,
  type GrantProblem,
  type LiveGrant,
} from "./consent";
import { trialCantReach, withGrant } from "./gate";
import { connectorById, realMoneyLock, whyUnavailable, type Unavailable } from "./registry";
import {
  BadRequest,
  type ActContext,
  type ActionDetails,
  type ActionDraft,
  type CheckContext,
  type Connector,
  type PartnerEvent,
  type PrefilledStep,
} from "./types";

// The one way anything moves on a person's account (spec step 309, docs/connectors.md):
//
//   plan     the adapter fills in the steps; nothing is sent; who proposed it  -> awaiting_yes
//            is kept (an AI's grant, or the person)
//   answer   the person's own yes on exactly that move and amount, or no        -> approved | declined
//   hold     it waits CONNECTOR_HOLD_MINUTES, cancellable in Jane: for money,   (the jobs queue's
//            the one undo window                                                 run_at)
//   execute  every check again, the grant's too, then the adapter acts inside   -> succeeded |
//            the grant, with a key from the move's id                              partner_pending |
//                                                                                  refused | failed
//
// An AI's grant reaches planAction only: the yes is the person's own signed-in action
// (src/app/settings/connections/actions.ts), and the run is the jobs queue's. Each move between
// statuses is a compare-and-set on the status before it, so two taps, two job runners or a retry
// can't act twice. What a plan, a yes and a run depend on that another request of the person's can
// change (the consent, the grant, what the caps count) is read once more under their permission
// lock (allowedNow), in one change with the write. Every step writes to audit_log and
// analytics_events. The adapter's acting methods only work inside this file's grant (./gate.ts).
// Reverses part of Lean cut 8 (#2473) by the founders' decision of 2026-12-18.

export type ConnectorStatus =
  | "awaiting_yes"
  | "approved"
  | "running"
  | "partner_pending"
  // The last step is the person's: the steps are theirs to follow (ActResult "handed_off").
  | "handed_off"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "declined"
  | "refused"
  | "reversed"
  // Done, then it didn't hold (PartnerEvent "undone").
  | "undone";

export type RefuseReason =
  | Unavailable
  | "unknown"
  | "cant_do"
  | "no_consent"
  | "bad_request"
  // An adapter's own check against the person's data said no (Connector.prepare / guard).
  | "check_failed"
  | "bad_amount"
  | "over_cap"
  | "daily_count"
  | "daily_amount"
  | "changed"
  | "expired"
  | "not_waiting"
  | "key_reused"
  // An AI's proposal: the grant isn't this person's or this AI's, or doesn't cover the move.
  | "no_grant"
  | "grant_expired"
  | "grant_revoked"
  // More than the AI's grant allows, per move or in a day.
  | "over_grant"
  // A key of the kind undoApproval cancels (finding:<id>, src/lib/standing-rules.ts).
  | "key_reserved";

const REFUSED_WORDS: Record<RefuseReason, string> = {
  off: "Connections aren't on yet.",
  killed: "Connections are paused for a moment.",
  switched_off: "That connection isn't on yet.",
  trial: "Try Jane uses sample data, so nothing real is sent.",
  sandbox_for_samples: "That connection only works with sample data.",
  real_for_real: "Sample data never goes to a real company.",
  no_real_actions: "Jane doesn't act on real accounts yet.",
  no_real_money: "Jane doesn't move real money yet.",
  no_real_trading: "Jane doesn't place real orders yet.",
  needs_review: "That needs a qualified person's review before Jane can suggest it.",
  unknown: "Jane doesn't know that connection.",
  cant_do: "That connection can't do that.",
  no_consent: "You haven't allowed that connection to do this.",
  bad_request: "Some of that is missing or doesn't fit together.",
  check_failed: "That doesn't check out against your accounts: it could pay twice, or isn't yours.",
  bad_amount: "That amount doesn't look right.",
  over_cap: "That's more than Jane can do in one go.",
  daily_count: "That's more actions than Jane does in one day.",
  daily_amount: "That's more than Jane moves in one day.",
  changed: "That changed since you saw it. Check it again.",
  expired: "That's too old to act on. Ask again.",
  not_waiting: "That's already been answered.",
  key_reused: "That was already asked for, differently.",
  no_grant: "That AI isn't allowed to ask for this.",
  grant_expired: "That AI's permission has ended.",
  grant_revoked: "You took that AI's permission back.",
  over_grant: "That's more than you allowed that AI.",
  key_reserved: "That was asked for in a way Jane can't use.",
};

export class ConnectorRefused extends Error {
  constructor(readonly reason: RefuseReason) {
    super(REFUSED_WORDS[reason]);
    this.name = "ConnectorRefused";
  }
}

type Options = { client?: PrismaClient; now?: Date };

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// The job that runs a move once its hold is over (src/lib/jobs.ts). Not connector_execute, which
// stays retired there.
const MOVE_JOB = "account_move";
// undoApproval cancels the plan under a finding's key (src/lib/standing-rules.ts): never one here.
const RESERVED_KEY = "finding:";
// Statuses that count against the daily caps: said yes to, running, or done.
const COUNTED: ConnectorStatus[] = ["approved", "running", "partner_pending", "succeeded"];
// What counts against an AI's grant: what it proposed that's still waiting, and the above.
const PROPOSED: ConnectorStatus[] = ["awaiting_yes", ...COUNTED];
// Where a cancel can still take a move back: before it runs, in Jane, always; once sent, at the
// partner, while the partner allows (the move's cancelUntil).
const BEFORE_RUN: ConnectorStatus[] = ["awaiting_yes", "approved"];
const AT_PARTNER: ConnectorStatus[] = ["partner_pending", "succeeded"];

// What a yes is for: the adapter, the kind, the amount, the details and who proposed it (an AI's
// grant, or null for the person). Sorted keys, so the same move always gives the same fingerprint,
// and a grant swapped on the row reads as changed.
export function fingerprintOf(
  connectorId: string,
  draft: Omit<ActionDraft, "summary" | "steps">,
  grantId: string | null = null,
) {
  const details = Object.fromEntries(
    Object.entries(draft.details).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return createHash("sha256")
    .update(JSON.stringify([connectorId, draft.kind, draft.amountCents, details, grantId]))
    .digest("hex");
}

const auditStep = (
  actor: AuditActor,
  event: AuditEvent,
  userId: string,
  metadata: Record<string, string | number | boolean | null>,
) => logAudit(actor, event, { type: "user", id: userId }, metadata);

const person = (userId: string): AuditActor => ({ type: "user", id: userId });

// Whether this adapter may serve this person now: the switches, the kill switches, who they are.
async function usable(
  userId: string,
  connectorId: string,
  client: PrismaClient,
  proposedByAi: boolean,
) {
  const connector = connectorById(connectorId);
  if (!connector) throw new ConnectorRefused("unknown");
  const sampleData = await onSampleDataOnly(userId, { client });
  // The kill switch thrown from /admin/health lives in the ops store, not the environment: brought
  // up to date (at most every few seconds) before it is asked.
  await freshSwitches({ client });
  // whyUnavailable also holds back a personalized investment or tax recommendation for a real
  // person, an AI's proposed buy included, until a qualified reviewer is in place, at plan, yes and
  // run alike.
  const why = whyUnavailable(connector, { userId, sampleData, proposedByAi });
  if (why) throw new ConnectorRefused(why);
  return connector;
}

// An AI's grant, at every step: live, the person's own, at plan this AI's, and covering every scope
// the adapter needs.
function grantCovering(grant: LiveGrant | GrantProblem, connector: Connector): LiveGrant {
  if (typeof grant === "string") throw new ConnectorRefused(grant);
  if (!connector.scopes.every((scope) => grant.scopes.includes(scope))) {
    throw new ConnectorRefused("no_grant");
  }
  return grant;
}

async function grantFor(
  userId: string,
  grantId: string,
  connector: Connector,
  { client, now, grantee }: { client: PrismaClient; now: Date; grantee?: string },
): Promise<LiveGrant> {
  return grantCovering(await liveGrant(userId, grantId, { client, now, grantee }), connector);
}

// The person's moves that match, for the counts below: through their scope, or on the connection
// that holds their permission lock.
type MovesOf = (where: Prisma.ConnectorActionWhereInput) => Promise<{ amountCents: number }[]>;
const movesOf =
  (userId: string, client: PrismaClient): MovesOf =>
  (where) =>
    scopedFor(userId, client).connectorActions.findMany({ where, select: { amountCents: true } });
const movesIn =
  (tx: PersonTx, userId: string): MovesOf =>
  (where) =>
    tx.connectorAction.findMany({ where: { ...where, userId }, select: { amountCents: true } });

// An AI's grant's own limits, which only narrow the caps: the most per move, and in 24 hours what
// it proposed that's waiting or counted, moves and cents.
async function withinGrant(
  moves: MovesOf,
  grant: LiveGrant,
  cents: number,
  { now, except }: { now: Date; except?: string },
) {
  if (grant.maxMoveCents !== null && cents > grant.maxMoveCents) {
    throw new ConnectorRefused("over_grant");
  }
  const since = new Date(now.getTime() - DAY);
  const proposed = await moves({
    grantId: grant.id,
    status: { in: PROPOSED },
    OR: [{ createdAt: { gte: since } }, { approvedAt: { gte: since } }, { runAt: { gte: since } }],
    ...(except && { id: { not: except } }),
  });
  const count = proposed.length + 1;
  const total = proposed.reduce((sum, row) => sum + row.amountCents, 0) + cents;
  if (grant.maxMovesPerDay !== null && count > grant.maxMovesPerDay) {
    throw new ConnectorRefused("over_grant");
  }
  if (grant.maxDayCents !== null && total > grant.maxDayCents) {
    throw new ConnectorRefused("over_grant");
  }
  if (count > CONNECTOR_DAILY_ACTIONS) throw new ConnectorRefused("daily_count");
  if (total > CONNECTOR_DAILY_CENTS) throw new ConnectorRefused("daily_amount");
}

async function withinDailyCaps(
  moves: MovesOf,
  cents: number,
  { now, except }: { now: Date; except?: string },
) {
  const since = new Date(now.getTime() - DAY);
  // Said yes to in the last day, or run (or due to run) since then: a money move's hold is a whole
  // day, so counting yeses alone would let it run alongside a day's worth of new ones.
  const counted = await moves({
    status: { in: COUNTED },
    OR: [{ approvedAt: { gte: since } }, { runAt: { gte: since } }],
    ...(except && { id: { not: except } }),
  });
  if (counted.length + 1 > CONNECTOR_DAILY_ACTIONS) throw new ConnectorRefused("daily_count");
  const total = counted.reduce((sum, row) => sum + row.amountCents, 0) + cents;
  if (total > CONNECTOR_DAILY_CENTS) throw new ConnectorRefused("daily_amount");
}

// The last look, under the person's permission lock (lockedPermissions in ./consent.ts): the
// consent, an AI's grant and its limits and, at the yes and the run, the daily caps, read together
// on the lock's own connection just before the write that depends on them. A revoke, a replaced
// grant or another yes of this person's has landed before it reads, or waits until it is done: two
// at once can't each count the other out. Returns the consent the move goes under.
async function allowedNow(
  tx: PersonTx,
  userId: string,
  connector: Connector,
  move: {
    cents: number;
    grantId: string | null;
    grantee?: string;
    except?: string;
    dailyCaps: boolean;
  },
  now: Date,
): Promise<string> {
  const consentId = await coveringConsentIn(tx, userId, connector);
  if (consentId === null) throw new ConnectorRefused("no_consent");
  const moves = movesIn(tx, userId);
  const { cents, except } = move;
  if (move.grantId !== null) {
    const found = await liveGrantIn(tx, userId, move.grantId, { grantee: move.grantee, now });
    await withinGrant(moves, grantCovering(found, connector), cents, { now, except });
  }
  if (move.dailyCaps) await withinDailyCaps(moves, cents, { now, except });
  return consentId;
}

function checkAmount(cents: number) {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new ConnectorRefused("bad_amount");
  if (cents > CONNECTOR_ACTION_CAP_CENTS) throw new ConnectorRefused("over_cap");
}

// The adapter's own check against the person's data, again at the yes and before acting.
async function runGuard(
  connector: Connector,
  details: ActionDetails,
  context: CheckContext & { actionId: string },
) {
  if (!connector.guard) return;
  try {
    await connector.guard(details, context);
  } catch (error) {
    if (error instanceof BadRequest) throw new ConnectorRefused("check_failed");
    throw error;
  }
}

export type PlannedAction = {
  id: string;
  connectorId: string;
  summary: string;
  steps: PrefilledStep[];
  amountCents: number;
  fingerprint: string;
  status: string;
  grantId: string | null;
};

const PLANNED_SELECT = {
  id: true,
  connectorId: true,
  summary: true,
  steps: true,
  amountCents: true,
  fingerprint: true,
  status: true,
  grantId: true,
} as const;

const asPlanned = (row: Omit<PlannedAction, "steps"> & { steps: Prisma.JsonValue }) =>
  ({ ...row, steps: row.steps as PrefilledStep[] }) satisfies PlannedAction;

// Who proposes a move: the person (no grant), or an AI under its grant, named by its id and the AI
// it was given to (step 307's grant). An AI's grant reaches this function only.
type ProposedBy = { id: string; grantee: string };

// Plan: the adapter fills in the steps for the person to check. Sends nothing. Asking again with
// the same idempotency key returns the first plan, or refuses if it asked for something else.
export async function planAction(
  userId: string,
  connectorId: string,
  request: ActionDetails,
  {
    idempotencyKey,
    dryRun = false,
    grant,
    client = defaultClient,
    now = new Date(),
  }: Options & { idempotencyKey: string; dryRun?: boolean; grant?: ProposedBy },
): Promise<PlannedAction> {
  if (idempotencyKey.startsWith(RESERVED_KEY)) throw new ConnectorRefused("key_reserved");
  const connector = await usable(userId, connectorId, client, grant !== undefined);
  if (!connector.prefill || !connector.capabilities.includes("prefill")) {
    throw new ConnectorRefused("cant_do");
  }
  if (!(await consentCovers(userId, connector, { client }))) {
    throw new ConnectorRefused("no_consent");
  }
  const ai = grant
    ? await grantFor(userId, grant.id, connector, { client, now, grantee: grant.grantee })
    : null;
  // The plan already made with this key, if any: its own row isn't a twin of itself.
  const prior = await scopedFor(userId, client).connectorActions.findFirst({
    where: { idempotencyKey },
    select: { id: true },
  });
  let draft: ActionDraft;
  try {
    const checked = connector.prepare
      ? await connector
          .prepare(request, { userId, client, now, ...(prior && { actionId: prior.id }) })
          .catch((error: unknown) => {
            throw error instanceof BadRequest ? new ConnectorRefused("check_failed") : error;
          })
      : request;
    draft = connector.prefill(checked);
  } catch (error) {
    if (error instanceof BadRequest) throw new ConnectorRefused("bad_request");
    throw error;
  }
  checkAmount(draft.amountCents);
  const grantId = ai?.id ?? null;
  const fingerprint = fingerprintOf(connector.id, draft, grantId);
  let written;
  try {
    written = await lockedPermissions(
      userId,
      async (tx) => {
        const existing = await tx.connectorAction.findFirst({
          where: { userId, idempotencyKey },
          select: { ...PLANNED_SELECT, dryRun: true },
        });
        // The consent and the grant once more, and over the grant's limits is refused here: before
        // anything is written, and with nothing else of this person's planned or revoked meanwhile
        // (the adapter's `prepare` above may have taken a while).
        await allowedNow(
          tx,
          userId,
          connector,
          {
            cents: draft.amountCents,
            grantId,
            grantee: grant?.grantee,
            except: existing?.id,
            dailyCaps: false,
          },
          now,
        );
        if (existing) {
          // A dry run and a live plan never share a key: asking for one with the other's key must
          // not hand back a move that, once approved, runs in the other mode. Nor do two proposers.
          if (
            existing.fingerprint !== fingerprint ||
            existing.connectorId !== connector.id ||
            existing.dryRun !== dryRun ||
            existing.grantId !== grantId
          ) {
            throw new ConnectorRefused("key_reused");
          }
          return { row: existing, made: false };
        }
        const row = await tx.connectorAction.create({
          data: {
            userId,
            connectorId: connector.id,
            kind: draft.kind,
            amountCents: draft.amountCents,
            summary: draft.summary.slice(0, 300),
            steps: draft.steps as unknown as Prisma.InputJsonValue,
            details: draft.details as Prisma.InputJsonValue,
            fingerprint,
            idempotencyKey,
            dryRun,
            simulated: connector.reach !== "real" || dryRun,
            grantId,
            expiresAt: new Date(now.getTime() + CONNECTOR_PLAN_HOURS * 60 * MINUTE),
            createdAt: now,
          },
          select: PLANNED_SELECT,
        });
        return { row, made: true };
      },
      client,
    );
  } catch (error) {
    // Two plans with one key at once that the lock didn't put in line: the other one won.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return planAction(userId, connectorId, request, {
        idempotencyKey,
        dryRun,
        grant,
        client,
        now,
      });
    }
    throw error;
  }
  // Asked for again with the same key: the first plan, recorded once.
  if (!written.made) return asPlanned(written.row);
  const { row } = written;
  await auditStep(person(userId), "connector_action_planned", userId, {
    connector: connector.id,
    action: row.id,
    kind: draft.kind,
    cents: draft.amountCents,
    dry_run: dryRun,
    grant_id: grantId,
  });
  await track(userId, "connector_action_planned", {
    connector: connector.id,
    kind: draft.kind,
    dry_run: dryRun,
    by_ai: grantId !== null,
  });
  return asPlanned(row);
}

async function refuse(
  userId: string,
  actionId: string,
  from: ConnectorStatus,
  reason: RefuseReason,
  { client, now }: { client: PrismaClient; now: Date },
) {
  const { count } = await scopedFor(userId, client).connectorActions.updateMany({
    where: { id: actionId, status: from },
    data: { status: "refused", reason, finishedAt: now },
  });
  if (count === 0) return;
  await auditStep(SYSTEM_ACTOR, "connector_action_refused", userId, { action: actionId, reason });
  await track(userId, "connector_action_refused", { reason });
}

export type Answer =
  // The yes carries what the person saw: the amount and the fingerprint on the card.
  { yes: true; amountCents: number; fingerprint: string } | { yes: false };

// The person's own answer, signed in (no AI's grant reaches it). A yes must name this exact move and
// amount; then it waits out the hold and goes on the jobs queue. A second tap finds it already
// answered and does nothing.
export async function answerAction(
  userId: string,
  actionId: string,
  answer: Answer,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<ConnectorStatus> {
  const db = scopedFor(userId, client);
  const action = await db.connectorActions.findFirst({
    where: { id: actionId },
    select: {
      connectorId: true,
      status: true,
      amountCents: true,
      fingerprint: true,
      expiresAt: true,
      kind: true,
      details: true,
      grantId: true,
    },
  });
  if (!action) throw new ConnectorRefused("not_waiting");
  if (action.status !== "awaiting_yes") return action.status as ConnectorStatus;

  if (!answer.yes) {
    const { count } = await db.connectorActions.updateMany({
      where: { id: actionId, status: "awaiting_yes" },
      data: { status: "declined", finishedAt: now },
    });
    if (count === 1) {
      await auditStep(person(userId), "connector_action_declined", userId, { action: actionId });
      await track(userId, "connector_action_declined", { connector: action.connectorId });
    }
    return "declined";
  }

  if (action.expiresAt <= now) {
    await refuse(userId, actionId, "awaiting_yes", "expired", { client, now });
    throw new ConnectorRefused("expired");
  }
  if (answer.amountCents !== action.amountCents || answer.fingerprint !== action.fingerprint) {
    throw new ConnectorRefused("changed");
  }
  // The row still holds what was planned, who proposed it included.
  const stored = { kind: action.kind, amountCents: action.amountCents };
  const details = action.details as ActionDetails;
  if (
    fingerprintOf(action.connectorId, { ...stored, details }, action.grantId) !== action.fingerprint
  ) {
    throw new ConnectorRefused("changed");
  }
  const connector = await usable(userId, action.connectorId, client, action.grantId !== null);
  if (!(await consentCovers(userId, connector, { client }))) {
    throw new ConnectorRefused("no_consent");
  }
  checkAmount(action.amountCents);
  if (action.grantId !== null) {
    try {
      const ai = await grantFor(userId, action.grantId, connector, { client, now });
      await withinGrant(movesOf(userId, client), ai, action.amountCents, { now, except: actionId });
    } catch (error) {
      // A grant that's gone can't come back for this move: it ends here rather than wait.
      if (
        error instanceof ConnectorRefused &&
        ["no_grant", "grant_expired", "grant_revoked"].includes(error.reason)
      ) {
        await refuse(userId, actionId, "awaiting_yes", error.reason, { client, now });
      }
      throw error;
    }
  }
  const moves = movesOf(userId, client);
  await withinDailyCaps(moves, action.amountCents, { now, except: actionId });
  await runGuard(connector, details, { userId, client, now, actionId });

  const hold = connector.movesMoney ? CONNECTOR_HOLD_MINUTES.money : CONNECTOR_HOLD_MINUTES.other;
  const runAt = new Date(now.getTime() + hold * MINUTE);
  // What another request of theirs could have changed since, and the yes itself, in one change
  // under their lock: ten yeses at once are counted one after another, never each without the rest.
  const taken = await lockedPermissions(
    userId,
    async (tx) => {
      const consentId = await allowedNow(
        tx,
        userId,
        connector,
        { cents: action.amountCents, grantId: action.grantId, except: actionId, dailyCaps: true },
        now,
      );
      const { count } = await tx.connectorAction.updateMany({
        where: { userId, id: actionId, status: "awaiting_yes" },
        data: {
          status: "approved",
          approvedAt: now,
          approvedCents: answer.amountCents,
          consentId,
          runAt,
        },
      });
      return count === 1;
    },
    client,
  );
  if (!taken) {
    // Answered in between: another tap's yes (which queued it), a no, or a cancel. What it is now.
    const after = await db.connectorActions.findFirst({
      where: { id: actionId },
      select: { status: true },
    });
    if (!after) throw new ConnectorRefused("not_waiting");
    return after.status as ConnectorStatus;
  }
  await enqueueJob(MOVE_JOB, { userId, actionId }, { client, now, runAt });
  await auditStep(person(userId), "connector_action_approved", userId, {
    connector: connector.id,
    action: actionId,
    cents: action.amountCents,
    run_at: runAt.toISOString(),
  });
  await track(userId, "connector_action_approved", {
    connector: connector.id,
    kind: action.kind,
  });
  return "approved";
}

// What the adapter is handed inside the grant: the partner's idempotency key from the move's id,
// and the day it runs, the person's own (src/lib/today.ts), so a money adapter sends it for today
// (the hold was the undo window). Read before the grant opens: a failed read reaches no partner.
// A cancel carries its own key: a partner that answers a key it has seen with what it said the
// first time would answer a cancel under the act's key with the act, and two cancel taps at once
// carry the same one.
async function contextFor(
  db: Pick<ScopedDb, "userId" | "me">,
  actionId: string,
  aiGrantId: string | null,
  now: Date,
  step: "act" | "cancel" = "act",
): Promise<ActContext> {
  return {
    userId: db.userId,
    actionId,
    idempotencyKey: step === "act" ? `jane_${actionId}` : `jane_${actionId}_cancel`,
    now,
    today: await todayFor(db, now),
    aiGrantId,
  };
}

// Cancel: before it runs, in Jane, always (switches and kill switches don't stop a cancel). After,
// at the partner, while it says it can still take it back: no switch stops that either, since a
// cancel only takes back. The one thing that does is a trial person at an adapter that calls
// anybody (trialCantReach): a row forged for one never reaches a company's sandbox by a cancel.
// `beforePartner`: the cancel is one conditional write that only takes a plan still waiting for
// the person's yes or in its hold, and it also moves the plan's idempotency key to the one given, so
// a plan that has started running is never reached for, and a cancelled one never keeps its key.
export async function cancelAction(
  userId: string,
  actionId: string,
  {
    client = defaultClient,
    now = new Date(),
    beforePartner,
  }: Options & { beforePartner?: { idempotencyKey: string } } = {},
): Promise<boolean> {
  const db = scopedFor(userId, client);
  const before = await db.connectorActions.updateMany({
    where: { id: actionId, status: { in: BEFORE_RUN } },
    data: {
      status: "cancelled",
      finishedAt: now,
      ...(beforePartner && { idempotencyKey: beforePartner.idempotencyKey }),
    },
  });
  let cancelled = before.count === 1;
  if (!cancelled && beforePartner) return false;
  if (!cancelled) {
    const action = await db.connectorActions.findFirst({
      where: { id: actionId, status: { in: AT_PARTNER } },
      select: { connectorId: true, externalRef: true, cancelUntil: true, grantId: true },
    });
    const connector = action && connectorById(action.connectorId);
    if (!action?.externalRef || !action.cancelUntil || action.cancelUntil <= now || !connector) {
      return false;
    }
    const cancelAtPartner = connector.cancel;
    if (!cancelAtPartner) return false;
    // No move of a trial person's ever got this far (plan, yes and run all refuse it), so the row
    // isn't the pipeline's own: the partner is asked nothing.
    if (trialCantReach(connector.reach, userId)) {
      log.error("connector cancel refused: a trial person's move at an adapter that calls out", {
        action: actionId,
      });
      return false;
    }
    const { externalRef, grantId } = action;
    const context = await contextFor(db, actionId, grantId, now, "cancel");
    const grant = { connectorId: connector.id, actionId, userId, aiGrantId: grantId };
    const taken = await withGrant(grant, () => cancelAtPartner(externalRef, context));
    if (!taken) return false;
    const after = await db.connectorActions.updateMany({
      where: { id: actionId, status: { in: AT_PARTNER } },
      data: { status: "cancelled", finishedAt: now },
    });
    cancelled = after.count === 1;
  }
  if (cancelled) {
    await auditStep(person(userId), "connector_action_cancelled", userId, { action: actionId });
    await track(userId, "connector_action_cancelled", {});
  }
  return cancelled;
}

export type ExecuteResult = ConnectorStatus | "skipped";

// The job: every check again, as late as possible, then the adapter acts inside the grant. Runs
// at most once: the move from approved to running is the claim.
export async function executeAction(
  userId: string,
  actionId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<ExecuteResult> {
  const db = scopedFor(userId, client);
  const claim = await db.connectorActions.updateMany({
    where: { id: actionId, status: "approved", runAt: { lte: now } },
    data: { status: "running" },
  });
  if (claim.count === 0) return "skipped";
  let action;
  try {
    action = await db.connectorActions.findFirstOrThrow({
      where: { id: actionId },
      select: {
        connectorId: true,
        kind: true,
        amountCents: true,
        approvedCents: true,
        fingerprint: true,
        summary: true,
        steps: true,
        details: true,
        dryRun: true,
        grantId: true,
      },
    });
  } catch (error) {
    // Claimed but never read: nothing reached a partner, so the claim goes back for the retry.
    await db.connectorActions.updateMany({
      where: { id: actionId, status: "running" },
      data: { status: "approved" },
    });
    throw error;
  }
  const draft: ActionDraft = {
    kind: action.kind,
    amountCents: action.amountCents,
    summary: action.summary,
    steps: action.steps as PrefilledStep[],
    details: action.details as ActionDetails,
  };
  const { grantId } = action;
  const moves = movesOf(userId, client);

  let connector: Connector;
  let context: ActContext;
  try {
    connector = await usable(userId, action.connectorId, client, grantId !== null);
    if (!connector.act || !connector.capabilities.includes("act")) {
      throw new ConnectorRefused("cant_do");
    }
    // Exactly what they said yes to: the amount, and nothing in the stored move changed since,
    // who proposed it included.
    if (
      action.approvedCents !== action.amountCents ||
      fingerprintOf(connector.id, draft, grantId) !== action.fingerprint
    ) {
      throw new ConnectorRefused("changed");
    }
    checkAmount(action.amountCents);
    if (!(await consentCovers(userId, connector, { client }))) {
      throw new ConnectorRefused("no_consent");
    }
    // An AI's proposal runs only while its grant is still live and within its limits.
    if (grantId !== null) {
      const ai = await grantFor(userId, grantId, connector, { client, now });
      await withinGrant(moves, ai, action.amountCents, { now, except: actionId });
    }
    // The real-money locks once more, on top of whyUnavailable's: all false today.
    const lock = realMoneyLock(connector);
    if (lock) throw new ConnectorRefused(lock);
    await withinDailyCaps(moves, action.amountCents, { now, except: actionId });
    await runGuard(connector, draft.details, { userId, client, now, actionId });
    context = await contextFor(db, actionId, grantId, now);
    // The last thing before the adapter is handed its grant, under the person's lock: the consent,
    // the grant and the caps once more (the guard above may have taken a while), and the move
    // stamped as running now, so a second runner's count sees this one. A revoke that lands after
    // this has missed the run (docs/connectors.md).
    const stillRunning = await lockedPermissions(
      userId,
      async (tx) => {
        await allowedNow(
          tx,
          userId,
          connector,
          { cents: action.amountCents, grantId, except: actionId, dailyCaps: true },
          now,
        );
        const stamped = await tx.connectorAction.updateMany({
          where: { userId, id: actionId, status: "running" },
          data: { runAt: now },
        });
        return stamped.count === 1;
      },
      client,
    );
    // Only the team's mark moves a running move on (./stuck.ts): then it isn't this run's any more.
    if (!stillRunning) return "skipped";
  } catch (error) {
    if (!(error instanceof ConnectorRefused)) {
      // Nothing reached the adapter yet: hand the claim back, so the queue's retry (or a cancel)
      // finds it waiting rather than running forever.
      await db.connectorActions.updateMany({
        where: { id: actionId, status: "running" },
        data: { status: "approved" },
      });
      throw error;
    }
    await refuse(userId, actionId, "running", error.reason, { client, now });
    return "refused";
  }

  if (action.dryRun) {
    await db.connectorActions.updateMany({
      where: { id: actionId, status: "running" },
      data: {
        status: "succeeded",
        simulated: true,
        note: "Dry run: nothing was sent.",
        finishedAt: now,
      },
    });
    await auditStep(SYSTEM_ACTOR, "connector_action_executed", userId, {
      action: actionId,
      dry_run: true,
    });
    await track(userId, "connector_action_succeeded", { connector: connector.id, dry_run: true });
    return "succeeded";
  }

  const act = connector.act!;
  let result: Awaited<ReturnType<NonNullable<Connector["act"]>>>;
  try {
    const grant = { connectorId: connector.id, actionId, userId, aiGrantId: grantId };
    result = await withGrant(grant, () => act(draft, context));
  } catch {
    // Not retried: the partner may have acted. Its events, or the team, settle it.
    return failAction(userId, connector.id, actionId, undefined, { client, now });
  }
  const status: ConnectorStatus =
    result.state === "done"
      ? "succeeded"
      : result.state === "handed_off"
        ? "handed_off"
        : "partner_pending";
  try {
    // The partner has answered: saving what it said is tried again before giving up, and act is
    // never run a second time.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await db.connectorActions.updateMany({
          where: { id: actionId, status: "running" },
          data: {
            status,
            externalRef: result.externalRef,
            cancelUntil: result.cancelUntil,
            note: result.note.slice(0, 500),
            // When it was actually dispatched (not when it was scheduled): the daily cap and the
            // settlement window both count from here.
            runAt: now,
            ...(status === "succeeded" && { finishedAt: now }),
          },
        });
        break;
      } catch (error) {
        if (attempt >= RESULT_SAVE_ATTEMPTS) throw error;
      }
    }
  } catch {
    // The partner acted but the result could not be saved: kept as waiting to hear back, with its
    // own reference, so its events or the team can settle it. Failed only if even that fails.
    try {
      await db.connectorActions.updateMany({
        where: { id: actionId, status: "running" },
        data: {
          status: "partner_pending",
          externalRef: result.externalRef,
          note: "Waiting to hear back from the partner.",
          runAt: now,
        },
      });
      return "partner_pending";
    } catch {
      return failAction(userId, connector.id, actionId, result.externalRef, { client, now });
    }
  }
  // Saved: the partner's answer is the result. A failed audit or analytics write after it is
  // reported, not turned into a failure of the move.
  try {
    await auditStep(SYSTEM_ACTOR, "connector_action_executed", userId, {
      connector: connector.id,
      action: actionId,
      status,
      simulated: connector.reach !== "real",
    });
    await track(userId, `connector_action_${status}`, { connector: connector.id });
  } catch (error) {
    log.error("connector action saved, its record failed", {
      action: actionId,
      status,
      error: error instanceof Error ? error.name : "unknown",
    });
  }
  return status;
}

const RESULT_SAVE_ATTEMPTS = 3;

async function failAction(
  userId: string,
  connectorId: string,
  actionId: string,
  externalRef: string | undefined,
  { client, now }: { client: PrismaClient; now: Date },
): Promise<ExecuteResult> {
  const reason = "act_failed";
  await scopedFor(userId, client).connectorActions.updateMany({
    where: { id: actionId, status: "running" },
    data: { status: "failed", reason, finishedAt: now, ...(externalRef && { externalRef }) },
  });
  await auditStep(SYSTEM_ACTOR, "connector_action_failed", userId, {
    connector: connectorId,
    action: actionId,
    reason,
  });
  await track(userId, "connector_action_failed", { connector: connectorId, reason });
  return "failed";
}

// What a partner's events say happened to a move (step 302 reads them). Moves it on only from a
// status where that makes sense; a late or repeated event changes nothing.
const AFTER_EVENT: Record<
  PartnerEvent["outcome"],
  { from: ConnectorStatus[]; to: ConnectorStatus } | null
> = {
  // handed_off: the person's own last step, seen done.
  done: { from: ["partner_pending", "handed_off"], to: "succeeded" },
  failed: { from: ["partner_pending"], to: "failed" },
  // Money can come back weeks after it settled (an ACH return).
  reversed: { from: ["partner_pending", "succeeded"], to: "reversed" },
  // Done, or about to be, then not. The person is told, and Jane can try another way.
  undone: { from: ["partner_pending", "succeeded", "handed_off"], to: "undone" },
  info: null,
};

export async function applyPartnerEvent(
  userId: string,
  actionId: string,
  event: PartnerEvent,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<ConnectorStatus | null> {
  const move = AFTER_EVENT[event.outcome];
  let moved: ConnectorStatus | null = null;
  if (move) {
    const { count } = await scopedFor(userId, client).connectorActions.updateMany({
      where: { id: actionId, status: { in: move.from } },
      data: {
        status: move.to,
        note: event.note.slice(0, 500),
        ...(move.to === "failed" && { reason: "partner_failed" }),
        finishedAt: now,
      },
    });
    if (count === 1) moved = move.to;
  }
  await auditStep(SYSTEM_ACTOR, "connector_action_updated", userId, {
    action: actionId,
    outcome: event.outcome,
    moved: moved ?? "no",
  });
  if (moved) await track(userId, `connector_action_${moved}`, { via: "partner" });
  return moved;
}

export type ActionRow = {
  id: string;
  connectorId: string;
  summary: string;
  steps: PrefilledStep[];
  amountCents: number;
  fingerprint: string;
  status: string;
  grantId: string | null;
  simulated: boolean;
  runAt: Date | null;
  cancelUntil: Date | null;
  // Whether a cancel can still take it back now (cancelAction's own rule), so the page offers
  // Cancel only where it works.
  cancellable: boolean;
  note: string | null;
  createdAt: Date;
};

// What cancelAction would find: a move that hasn't run, or one its adapter can still take back at
// the partner.
function canCancel(
  row: {
    connectorId: string;
    status: string;
    externalRef: string | null;
    cancelUntil: Date | null;
  },
  now: Date,
): boolean {
  if ((BEFORE_RUN as string[]).includes(row.status)) return true;
  if (!(AT_PARTNER as string[]).includes(row.status)) return false;
  if (row.externalRef === null || row.cancelUntil === null || row.cancelUntil <= now) return false;
  return connectorById(row.connectorId)?.cancel !== undefined;
}

// In its hold, running, or not settled yet: still the person's to watch or cancel.
const UNDER_WAY: ConnectorStatus[] = ["approved", "running", "partner_pending", "handed_off"];
// The most open moves the page lists. Far above what the caps let through in a day.
const OPEN_SHOWN = 100;

// The person's moves for the settings page, newest first: every one that's still open (waiting for
// their yes and not too old to answer, or under way), so newer ones never push a move that needs
// their yes off the page, and the newest `take` of the rest.
export async function listActions(
  userId: string,
  { client = defaultClient, now = new Date(), take = 20 }: Options & { take?: number } = {},
): Promise<ActionRow[]> {
  const db = scopedFor(userId, client);
  const open = {
    OR: [{ status: "awaiting_yes", expiresAt: { gt: now } }, { status: { in: UNDER_WAY } }],
  };
  const select = {
    ...PLANNED_SELECT,
    simulated: true,
    runAt: true,
    cancelUntil: true,
    externalRef: true,
    note: true,
    createdAt: true,
  } as const;
  const newestFirst = [{ createdAt: "desc" }, { id: "desc" }] as const;
  const [waiting, rest] = await Promise.all([
    db.connectorActions.findMany({
      where: open,
      orderBy: [...newestFirst],
      take: OPEN_SHOWN,
      select,
    }),
    db.connectorActions.findMany({
      where: { NOT: open },
      orderBy: [...newestFirst],
      take,
      select,
    }),
  ]);
  return [...waiting, ...rest]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
    .map(({ externalRef, ...row }) => ({
      ...row,
      steps: row.steps as PrefilledStep[],
      // The partner's reference stays here: the page needs only whether a cancel still works.
      cancellable: canCancel({ ...row, externalRef }, now),
    }));
}

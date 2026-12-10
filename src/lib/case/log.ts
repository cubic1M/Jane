import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, type PersonTx } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import type { SystemTx } from "@/lib/system-db";
import { decisionRow, keepDecision, type Decision } from "./decisions";
import type { CaseEvent, CaseState } from "./events";
import { writeJob, type CaseJob } from "./outbox";
import { rowOf } from "./replay";
import { OPEN_STEP, stepChange, underWay } from "./step";
import { transition, type Transition } from "./transition";

// Writing a case's log (case_events) and its decision record (case_decisions). One rule: an event
// is written in the same transaction as the change it records, by whoever holds the action's row,
// so there is one writer per action at a time and each takes the next number. The choice that led
// to an event is written with it. Nothing else writes either table.

// A transaction through one of the two doors (docs/security/rls.md): the person's, or the system's
// for the team's queue.
type CaseTx = PersonTx | SystemTx;
// Both are the same transaction client behind a brand; the raw-call check reads one brand at a
// time, not a union of them.
const behindDoor = (tx: CaseTx) => tx as PersonTx;

// An action's row, held until the transaction ends, and how it stood when it was taken.
export type LockedCase = {
  userId: string;
  actionId: string;
  state: CaseState;
  revision: number;
};

// Takes the action's row; null when it is gone (an approval taken back deletes its action). A
// second writer waits here until the first has committed, then sees what it wrote. "No key": rows
// that only point at the action (a message) can still be added meanwhile.
export async function lockCase(
  tx: CaseTx,
  userId: string,
  actionId: string,
): Promise<LockedCase | null> {
  const [row] = await behindDoor(tx).$queryRaw<
    { status: string; agent: string | null; revision: number }[]
  >`
    SELECT status::text AS status, agent_state::text AS agent, revision FROM actions
    WHERE id = ${actionId} AND user_id = ${userId}
    FOR NO KEY UPDATE`;
  if (!row) return null;
  const { revision, ...state } = row;
  return { userId, actionId, state: state as CaseState, revision };
}

// What an event does to the case's attempts (./step.ts), and the one it happened in: the one under
// way, else the last. Part of the same transaction as the event, under the same hold.
async function stepOf(tx: CaseTx, held: LockedCase, event: CaseEvent): Promise<string | null> {
  const { userId, actionId } = held;
  const steps = behindDoor(tx).caseStep;
  const latest = await steps.findFirst({
    where: { actionId, userId },
    orderBy: { position: "desc" },
    select: { id: true, status: true, position: true },
  });
  const change = stepChange(event, transition(held.state, event).state);
  let open = latest && OPEN_STEP.includes(latest.status) ? latest : null;
  const channel = !open && change?.begins ? change.begins : latest ? null : underWay(event);
  if (channel) {
    open = await steps.create({
      data: {
        userId,
        actionId,
        position: (latest?.position ?? 0) + 1,
        channel,
        scheduledAt: event.at,
      },
      select: { id: true, status: true, position: true },
    });
  }
  if (open && change) {
    const { status, result, deadlineAt } = change;
    await steps.updateMany({
      where: { id: open.id, userId },
      data: { status, result, deadlineAt },
    });
  }
  return (open ?? latest)?.id ?? null;
}

// Adds the next numbered decision to a held case; eventSeq is the event it led to, if any. A record
// that fails its own check is written trimmed, or left out: it never takes the move down with it.
async function writeDecision(
  tx: CaseTx,
  held: LockedCase,
  decision: Decision,
  { at, eventSeq }: { at: Date; eventSeq: number | null },
): Promise<void> {
  const { userId, actionId } = held;
  const { kept, failed } = keepDecision(decision);
  if (failed.length > 0) {
    // The keys only: a value that failed is what must not be repeated anywhere.
    log.error(kept ? "A decision record was trimmed" : "A decision record couldn't be kept", {
      actionId,
      key: failed.join(","),
    });
  }
  if (!kept) return;
  const decisions = behindDoor(tx).caseDecision;
  const last = await decisions.findFirst({
    where: { actionId, userId },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  await decisions.create({
    data: {
      userId,
      actionId,
      seq: (last?.seq ?? 0) + 1,
      ...decisionRow(kept),
      eventSeq,
      createdAt: at,
    },
  });
}

// A choice that led to no event: an email not sent again, a watch that waits another week.
export function recordDecision(
  tx: CaseTx,
  held: LockedCase,
  decision: Decision,
  { at = new Date() }: { at?: Date } = {},
): Promise<void> {
  return writeDecision(tx, held, decision, { at, eventSeq: null });
}

// Adds the next numbered event to a held case, with the decision that led to it.
export async function appendCaseEvent(
  tx: CaseTx,
  held: LockedCase,
  event: CaseEvent,
  { dedupeKey, decision }: { dedupeKey?: string; decision?: Decision } = {},
): Promise<void> {
  const { userId, actionId, state } = held;
  const stepId = await stepOf(tx, held, event);
  const last = await behindDoor(tx).caseEvent.findFirst({
    where: { actionId, userId },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  const seq = (last?.seq ?? 0) + 1;
  await behindDoor(tx).caseEvent.create({
    data: {
      userId,
      actionId,
      ...rowOf(event, seq, state),
      stepId,
      dedupeKey: dedupeKey ?? `${actionId}:${seq}`,
    },
  });
  if (decision) await writeDecision(tx, held, decision, { at: event.at, eventSeq: seq });
}

// One transaction as the person, holding their action.
export function withCase<T>(
  userId: string,
  actionId: string,
  run: (tx: PersonTx, held: LockedCase | null) => Promise<T>,
  client: PrismaClient = defaultClient,
): Promise<T> {
  return personTransaction(
    userId,
    async (tx) => run(tx, await lockCase(tx, userId, actionId)),
    client,
  );
}

// The columns a move may set besides the two the table decides.
export type CaseColumns = Omit<Prisma.ActionUncheckedUpdateManyInput, "status" | "agentState">;

// What may go with a move: other columns; a condition on the row; the event's own key, where the
// same thing must not be logged twice; jobs it calls for, written with it (./outbox.ts); and the
// decision that led to it (./choices.ts), which every event that is a choice comes with.
export type Move = {
  data?: CaseColumns;
  where?: Prisma.ActionWhereInput;
  dedupeKey?: string;
  jobs?: CaseJob[];
  decision?: Decision;
};

// The one way a case's status and agent state change: the table (./transition.ts) says what the
// held case becomes when this happens, and that, with whatever else belongs to it, is written
// together with the event. Null when it can't happen to the case as it stands, or `where` no longer
// matches: then nothing is written and nothing logged.
export async function moveCase(
  tx: CaseTx,
  held: LockedCase,
  event: CaseEvent,
  { data = {}, where = {}, dedupeKey, jobs = [], decision }: Move = {},
): Promise<Transition | null> {
  const next = transition(held.state, event);
  if (next.refused) return null;
  const { count } = await behindDoor(tx).action.updateMany({
    where: { ...where, id: held.actionId, userId: held.userId },
    data: { ...data, status: next.state.status, agentState: next.state.agent },
  });
  if (count === 0) return null;
  await appendCaseEvent(tx, held, event, { dedupeKey, decision });
  held.state = next.state;
  // Waiting for the company until a moment: the timer that comes back then is written with it.
  const timer: CaseJob[] =
    next.state.agent === "waiting_reply" && data.agentNextAt instanceof Date
      ? [timerFor(held, data.agentNextAt)]
      : [];
  for (const job of [...jobs, ...timer]) {
    await writeJob(behindDoor(tx), held.userId, job, { now: event.at });
  }
  return next;
}

// The agent's step at a moment, for the case as it will stand until then.
const timerFor = ({ userId, actionId, revision }: LockedCase, at: Date): CaseJob => ({
  kind: "agent_step",
  payload: { userId, actionId, wakeAt: at.toISOString(), revision },
  runAt: at,
});

// moveCase in a transaction of its own.
export function advanceCase(
  userId: string,
  actionId: string,
  event: CaseEvent,
  options: Parameters<typeof moveCase>[3] = {},
  client: PrismaClient = defaultClient,
): Promise<Transition | null> {
  return withCase(
    userId,
    actionId,
    async (tx, held) => (held ? moveCase(tx, held, event, options) : null),
    client,
  );
}

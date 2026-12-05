import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, type PersonTx } from "@/lib/db-scoped";
import type { SystemTx } from "@/lib/system-db";
import type { CaseEvent, CaseState } from "./events";
import { rowOf } from "./replay";
import { OPEN_STEP, stepChange, underWay } from "./step";
import { transition, type Transition } from "./transition";

// Writing a case's log (case_events). One rule: an event is written in the same transaction as
// the change it records, by whoever holds the action's row, so there is one writer per action at
// a time and each takes the next number.

// A transaction through one of the two doors (docs/security/rls.md): the person's, or the system's
// for the team's queue.
type CaseTx = PersonTx | SystemTx;
// Both are the same transaction client behind a brand; the raw-call check reads one brand at a
// time, not a union of them.
const behindDoor = (tx: CaseTx) => tx as PersonTx;

// An action's row, held until the transaction ends, and how it stood when it was taken.
export type LockedCase = { userId: string; actionId: string; state: CaseState };

// Takes the action's row; null when it is gone (an approval taken back deletes its action). A
// second writer waits here until the first has committed, then sees what it wrote. "No key": rows
// that only point at the action (a message) can still be added meanwhile.
export async function lockCase(
  tx: CaseTx,
  userId: string,
  actionId: string,
): Promise<LockedCase | null> {
  const [row] = await behindDoor(tx).$queryRaw<{ status: string; agent: string | null }[]>`
    SELECT status::text AS status, agent_state::text AS agent FROM actions
    WHERE id = ${actionId} AND user_id = ${userId}
    FOR NO KEY UPDATE`;
  return row ? { userId, actionId, state: row as CaseState } : null;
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

// Adds the next numbered event to a held case.
export async function appendCaseEvent(
  tx: CaseTx,
  held: LockedCase,
  event: CaseEvent,
  { dedupeKey }: { dedupeKey?: string } = {},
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

// The one way a case's status and agent state change: the table (./transition.ts) says what the
// held case becomes when this happens, and that, with whatever else belongs to it, is written
// together with the event. Null when it can't happen to the case as it stands, or `where` no longer
// matches: then nothing is written and nothing logged.
export async function moveCase(
  tx: CaseTx,
  held: LockedCase,
  event: CaseEvent,
  { data = {}, where = {} }: { data?: CaseColumns; where?: Prisma.ActionWhereInput } = {},
): Promise<Transition | null> {
  const next = transition(held.state, event);
  if (next.refused) return null;
  const { count } = await behindDoor(tx).action.updateMany({
    where: { ...where, id: held.actionId, userId: held.userId },
    data: { ...data, status: next.state.status, agentState: next.state.agent },
  });
  if (count === 0) return null;
  await appendCaseEvent(tx, held, event);
  held.state = next.state;
  return next;
}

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

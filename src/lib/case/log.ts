import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, type PersonTx } from "@/lib/db-scoped";
import type { SystemTx } from "@/lib/system-db";
import type { CaseEvent, CaseState } from "./events";
import { rowOf } from "./replay";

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

// Adds the next numbered event to a held case.
export async function appendCaseEvent(
  tx: CaseTx,
  { userId, actionId, state }: LockedCase,
  event: CaseEvent,
  { dedupeKey }: { dedupeKey?: string } = {},
): Promise<void> {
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

// A change to the action and its event, together. `write` says how many rows it changed: a
// conditional claim that took nothing logs nothing.
export function changeCase(
  userId: string,
  actionId: string,
  event: CaseEvent,
  write: (tx: PersonTx) => Promise<{ count: number }>,
  client: PrismaClient = defaultClient,
): Promise<number> {
  return withCase(
    userId,
    actionId,
    async (tx, held) => {
      if (!held) return 0;
      const { count } = await write(tx);
      if (count > 0) await appendCaseEvent(tx, held, event);
      return count;
    },
    client,
  );
}

// Something that happened and changes nothing on the action.
export function logCase(
  userId: string,
  actionId: string,
  event: CaseEvent,
  client: PrismaClient = defaultClient,
): Promise<void> {
  return withCase(
    userId,
    actionId,
    async (tx, held) => {
      if (held) await appendCaseEvent(tx, held, event);
    },
    client,
  );
}

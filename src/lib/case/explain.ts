import type { CaseState } from "./events";
import { eventOf, startOf, type LoggedEvent } from "./replay";
import { transition, type Effect, type Reason, type Refusal } from "./transition";

// A case's log, one step at a time: how the case stood before each event and after it, what the
// event set off, and which rule of the table said so. Pure, and nothing is stored for it, so it
// reads a case written before decisions were recorded as well as one written today.

export type Step = {
  seq: number;
  type: string;
  at: Date;
  before: CaseState;
  after: CaseState;
  effects: readonly Effect[];
  refused: Refusal | null;
  // Null for an event this version doesn't know: it is shown as changing nothing.
  reason: Reason | null;
};

export function explainCase(rows: readonly LoggedEvent[]): Step[] {
  const inOrder = [...rows].sort((a, b) => a.seq - b.seq);
  let state = startOf(inOrder[0]);
  return inOrder.map((row) => {
    const before = state;
    const shared = { seq: row.seq, type: row.type, at: row.createdAt, before };
    let next;
    try {
      next = transition(before, eventOf(row));
    } catch {
      return { ...shared, after: before, effects: [], refused: null, reason: null };
    }
    const { effects, refused, reason } = next;
    state = next.state;
    return { ...shared, after: state, effects, refused, reason };
  });
}

import { assertPayload, NEW_CASE, type CaseEvent, type CaseState } from "./events";
import { CASE_EVENT_TYPES, transition, type Refusal } from "./transition";

// A case's log read back: each row as its event, and the state the events add up to. Pure.

export type LoggedEvent = {
  seq: number;
  type: string;
  channel: string | null;
  payload: unknown;
  createdAt: Date;
};

const facts = (payload: unknown) => (payload ?? {}) as Record<string, unknown>;

// An event as the columns that hold it. The first row of a case also says how the case stood
// before it, since an action can be older than its log.
export function rowOf(event: CaseEvent, seq: number, before: CaseState) {
  const { type, at, channel, ...rest } = event;
  const payload: Record<string, string | number | boolean | null> = {
    ...(rest as Record<string, string | number | boolean>),
    ...(seq === 1 ? { fromStatus: before.status, fromAgent: before.agent } : {}),
  };
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) delete payload[key];
  }
  assertPayload(payload);
  return { seq, type, channel: channel ?? null, payload, createdAt: at };
}

export function eventOf(row: LoggedEvent): CaseEvent {
  if (!(CASE_EVENT_TYPES as readonly string[]).includes(row.type)) {
    throw new Error(`Unknown case event: ${row.type}`);
  }
  const { fromStatus, fromAgent, ...rest } = facts(row.payload);
  void fromStatus;
  void fromAgent;
  return {
    ...rest,
    type: row.type,
    at: row.createdAt,
    ...(row.channel ? { channel: row.channel } : {}),
  } as CaseEvent;
}

// How the case stood before its first logged event.
export function startOf(first: LoggedEvent | undefined): CaseState {
  const { fromStatus, fromAgent } = facts(first?.payload);
  return typeof fromStatus === "string"
    ? ({ status: fromStatus, agent: fromAgent ?? null } as CaseState)
    : NEW_CASE;
}

// The state the log adds up to, and any event in it that couldn't have happened where it did: a
// complete log replays with none and ends where the action's row says.
export function replay(rows: readonly LoggedEvent[]): {
  state: CaseState;
  refused: { seq: number; type: string; why: Refusal }[];
} {
  const inOrder = [...rows].sort((a, b) => a.seq - b.seq);
  let state = startOf(inOrder[0]);
  const refused: { seq: number; type: string; why: Refusal }[] = [];
  for (const row of inOrder) {
    const next = transition(state, eventOf(row));
    if (next.refused) refused.push({ seq: row.seq, type: row.type, why: next.refused });
    state = next.state;
  }
  return { state, refused };
}

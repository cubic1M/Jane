import { AGENT_MAX_FOLLOW_UPS } from "@/config/agent";
import type { ActionStatus, AgentState } from "@/generated/prisma/client";
import type { CaseEvent, CaseEventOf, CaseEventType, CaseState, SendKind } from "./events";

// What a case becomes when something happens to it, and what should be done about it. Pure: no
// database, no network and no clock (the time is on the event). One table, every event against
// every state of the agent: a pair left out doesn't compile.

export type Effect =
  // Write to the company: the first request, a follow-up, or an answer to its question.
  | { kind: "send"; message: SendKind | "answer" }
  // Come back to the case later, if nothing else has happened by then.
  | { kind: "wake" }
  // The person is told their request changed.
  | { kind: "tell_person" };

// "closed": the case is done or failed. "agent": the agent isn't in a state this can happen in.
// "status": it is, but the case's status says otherwise.
export type Refusal = "closed" | "agent" | "status";

export type Transition = { state: CaseState; effects: readonly Effect[]; refused: Refusal | null };

type Rule<T extends CaseEventType> = (state: CaseState, event: CaseEventOf<T>) => Transition;

// The agent's state as a key; "none" is an action the agent never took on (or gave back).
export type Phase = "none" | AgentState;
type Row<T extends CaseEventType> = Record<Phase, Rule<T>>;

// One row of the table, a rule for each state in this order. Every argument is required, so a new
// state of the agent fails here until every event says what it does in it; a new event fails at the
// table until it has a row.
function row<T extends CaseEventType>(
  none: Rule<T>,
  working: Rule<T>,
  waitingReply: Rule<T>,
  confirming: Rule<T>,
  switching: Rule<T>,
  handedOff: Rule<T>,
  finished: Rule<T>,
): Row<T> {
  return {
    none,
    working,
    waiting_reply: waitingReply,
    confirming,
    switching,
    handed_off: handedOff,
    finished,
  };
}

const NOTHING: readonly Effect[] = [];

const stay = (state: CaseState, ...effects: Effect[]): Transition => ({
  state,
  effects,
  refused: null,
});

const refused = (state: CaseState, why: Refusal): Transition => ({
  state,
  effects: NOTHING,
  refused: why,
});

// The next state, and the person told when the status changed (back to queued says nothing: that
// is a case waiting on the team).
function to(
  state: CaseState,
  next: Partial<CaseState>,
  ...effects: Effect[]
): { state: CaseState; effects: Effect[]; refused: null } {
  const after = { ...state, ...next };
  const told = after.status !== state.status && after.status !== "queued";
  return {
    state: after,
    effects: told ? [...effects, { kind: "tell_person" }] : effects,
    refused: null,
  };
}

const no = (state: CaseState) => refused(state, "agent");
const same = (state: CaseState) => stay(state);

const when =
  <T extends CaseEventType>(statuses: readonly ActionStatus[], rule: Rule<T>): Rule<T> =>
  (state, event) =>
    statuses.includes(state.status) ? rule(state, event) : refused(state, "status");

const handOff = (state: CaseState) => to(state, { status: "queued", agent: "handed_off" });
const finish = (state: CaseState) => to(state, { status: "done", agent: "finished" });

const started: Rule<"started"> = (state) => to(state, { agent: "working" });

const requestSent: Rule<"request_sent"> = (state) =>
  to(state, { status: "in_progress", agent: "waiting_reply" }, { kind: "wake" });

// The timer on a case waiting for a reply: follow up, or, with the follow-ups spent, pass it on.
const followUpDue: Rule<"follow_up_due"> = (state, event) =>
  event.sentSoFar >= AGENT_MAX_FOLLOW_UPS
    ? handOff(state)
    : stay(state, { kind: "send", message: "follow_up" }, { kind: "wake" });

const replyRead: Rule<"reply_read"> = (state, event) => {
  switch (event.outcome) {
    case "done":
      return finish(state);
    case "needs_info":
      switch (event.next) {
        // The answer goes out and the case waits again once it has (answer_sent).
        case "answer":
          return stay(state, { kind: "send", message: "answer" });
        case "never_share":
          return to(state, { status: "waiting_on_user", agent: "handed_off" });
        case "ask":
        case undefined:
          return to(state, { status: "waiting_on_user", agent: "waiting_reply" });
        default:
          return unreachable(event.next);
      }
    case "needs_person":
      return to(state, { status: "waiting_on_user", agent: "handed_off" });
    case "refused":
    case "unclear":
      return handOff(state);
    default:
      return unreachable(event.outcome);
  }
};

const callRead: Rule<"call_read"> = (state, event) => {
  switch (event.result) {
    case "lowered":
      return finish(state);
    case "offer":
      return to(state, { status: "waiting_on_user", agent: "confirming" });
    case "needs_person":
      return to(state, { status: "waiting_on_user", agent: "handed_off" });
    case "refused":
    case "no_answer":
    case "price_check":
    case "unclear":
      return handOff(state);
    default:
      return unreachable(event.result);
  }
};

const answerSent: Rule<"answer_sent"> = (state, event) => {
  const next = to(state, { status: "in_progress", agent: "waiting_reply" }, { kind: "wake" });
  // Their own answer moved the status as it was taken (answer_given): they are told once it left.
  return event.by === "owner" && !next.effects.some((e) => e.kind === "tell_person")
    ? { ...next, effects: [...next.effects, { kind: "tell_person" }] }
    : next;
};

const answerGiven: Rule<"answer_given"> = when(["waiting_on_user"], (state) =>
  stay({ ...state, status: "in_progress" }, { kind: "send", message: "answer" }),
);

const answerReleased: Rule<"answer_released"> = when(["in_progress"], (state) =>
  stay({ ...state, status: "waiting_on_user" }),
);

const refundSeen: Rule<"refund_seen"> = (state) =>
  state.status === "done"
    ? stay(state)
    : to(state, { status: "done", agent: state.agent === null ? null : "finished" });

// The team has it now: moving the status takes it off the agent.
const teamChanged: Rule<"team_changed"> = (state, event) =>
  stay({
    status: event.to,
    agent: event.to !== state.status && state.agent !== null ? "handed_off" : state.agent,
  });

const savingChecked: Rule<"saving_checked"> = when(["done"], same);

// Facts that change nothing and can be true of any case: a reply kept unread.
const kept = <T extends CaseEventType>(): Row<T> =>
  row<T>(same, same, same, same, same, same, same);

// prettier-ignore
const RULES: { [T in CaseEventType]: Row<T> } = {
  //                       none      working       waiting_reply   confirming     switching   handed_off  finished
  started:             row(started,  no,           no,             no,            no,         no,         no),
  start_failed:        row(no,       (s) => to(s, { agent: null }), no, no,       no,         no,         no),
  request_due:         row(no,       (s) => stay(s, { kind: "send", message: "request" }), no, no, no, no, no),
  request_sent:        row(no,       requestSent,  no,             no,            no,         no,         no),
  follow_up_due:       row(no,       no,           when(["in_progress"], followUpDue), no, no, no,        no),
  // A follow-up that has left is on record whatever the case did while it went.
  follow_up_sent:      row(no,       same,         same,           same,          same,       same,       same),
  send_failed:         row(no,       same,         same,           same,          same,       same,       same),
  // Only where an email can be decided on: a request or an answer (working), a follow-up (waiting).
  send_started:        row(no,       same,         same,           no,            no,         no,         no),
  late_send:           row(no,       same,         same,           same,          same,       same,       same),
  handed_off:          row(no,       handOff,      handOff,        handOff,       handOff,    no,         no),
  self_cancel_asked:   row(no,       (s) => to(s, { status: "waiting_on_user", agent: "confirming" }), no, no, no, no, no),
  self_cancel_reported: row(no,      no,           no,             when(["waiting_on_user"], (s) => to(s, { status: "in_progress" })), no, no, no),
  cancel_confirmed:    row(no,       no,           no,             finish,        no,         no,         no),
  cancel_charged:      row(no,       no,           no,             (s) => to(s, { status: "waiting_on_user", agent: "handed_off" }), no, no, no),
  cancel_reminded:     row(no,       no,           no,             (s) => to(s, { status: "waiting_on_user" }), no, no, no),
  switch_asked:        row(no,       (s) => to(s, { status: "waiting_on_user", agent: "switching" }), no, no, no, no, no),
  switch_bound:        row(no,       (s) => to(s, { status: "in_progress", agent: "switching" }), no, no, no, no, no),
  switch_confirmed:    row(no,       no,           no,             no,            finish,     no,         no),
  reply_kept:          kept(),
  reply_taken:         row(no,       no,           (s) => to(s, { agent: "working" }), no, no, no,       no),
  reply_read:          row(no,       replyRead,    no,             no,            no,         no,         no),
  reply_released:      row(no,       (s) => to(s, { agent: "waiting_reply" }), no, no, no,    no,         no),
  answer_given:        row(no,       answerGiven,  answerGiven,    no,            no,         no,         no),
  answer_released:     row(no,       answerReleased, answerReleased, no,          no,         no,         no),
  answer_sent:         row(no,       answerSent,   answerSent,     no,            no,         no,         no),
  call_read:           row(no,       callRead,     no,             no,            no,         no,         no),
  offer_answered:      row(no,       no,           no,             when(["waiting_on_user"], (s, e) => e.accepted ? handOff(s) : to(s, { status: "failed", agent: "finished" })), no, no, no),
  resumed:             row(no,       no,           no,             no,            no,         when(["queued"], (s) => to(s, { agent: "working" })), no),
  refund_seen:         row(refundSeen, refundSeen, refundSeen,     refundSeen,    refundSeen, refundSeen, refundSeen),
  saving_checked:      row(savingChecked, savingChecked, savingChecked, savingChecked, savingChecked, savingChecked, savingChecked),
  team_changed:        row(teamChanged, teamChanged, teamChanged,  teamChanged,   teamChanged, teamChanged, teamChanged),
  finished:            row(finish,   finish,       no,             no,            no,         no,         no),
};

export const CASE_EVENT_TYPES = Object.keys(RULES) as CaseEventType[];

const CLOSED: readonly ActionStatus[] = ["done", "failed"];

// What can still be said of a case that is done or failed. Anything else is refused: a reply is
// not read, a timer does nothing.
const AFTER_CLOSE: Partial<Record<CaseEventType, readonly ActionStatus[]>> = {
  reply_kept: CLOSED,
  follow_up_sent: CLOSED,
  late_send: CLOSED,
  send_failed: CLOSED,
  // A refund seen after the case was finished, and what the transactions show of its saving since.
  refund_seen: ["done"],
  saving_checked: ["done"],
};

export function transition(state: CaseState, event: CaseEvent): Transition {
  if (CLOSED.includes(state.status) && !AFTER_CLOSE[event.type]?.includes(state.status)) {
    return refused(state, "closed");
  }
  const rules = RULES[event.type] as Row<CaseEventType>;
  return rules[state.agent ?? "none"](state, event);
}

function unreachable(value: never): never {
  throw new Error(`Unhandled case value: ${String(value)}`);
}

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

// Which branch of the table was taken, as a code (its words: ./decision-words.ts).
export type Reason =
  | `refused_${Refusal}`
  | "nothing_changes"
  | "agent_takes_it"
  | "agent_gives_it_back"
  | "agent_takes_it_back"
  | "write_to_company"
  | "wait_for_reply"
  | "follow_ups_left"
  | "follow_ups_spent"
  | "team_takes_it"
  | "person_cancels"
  | "watch_for_charge"
  | "no_further_charge"
  | "charged_again"
  | "person_still_to_cancel"
  | "person_switches"
  | "partner_bound_it"
  | "switch_showed"
  | "reply_being_read"
  | "company_did_it"
  | "jane_answers"
  | "secret_asked"
  | "person_asked"
  | "company_wants_person"
  | "company_said_no"
  | "reply_unclear"
  | "wait_again"
  | "send_persons_answer"
  | "back_with_person"
  | "price_lowered"
  | "offer_for_person"
  | "nobody_answered"
  | "price_needs_check"
  | "offer_accepted"
  | "offer_declined"
  | "offer_taken"
  | "offer_pushed_back"
  | "ladder_call"
  | "owner_has_it"
  | "owner_accepts"
  | "waiting_for_next_bill"
  | "price_not_applied"
  | "money_came_back"
  | "money_after_done"
  | "saving_looked_at"
  | "team_set_status"
  | "finished";

type Outcome = { state: CaseState; effects: readonly Effect[]; refused: Refusal | null };
export type Transition = Outcome & { reason: Reason };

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

const stay = (state: CaseState, ...effects: Effect[]): Outcome => ({
  state,
  effects,
  refused: null,
});

const because = (reason: Reason, outcome: Outcome): Transition => ({ ...outcome, reason });

const refused = (state: CaseState, why: Refusal): Transition =>
  because(`refused_${why}`, { state, effects: NOTHING, refused: why });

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
const same = (state: CaseState) => because("nothing_changes", stay(state));

const when =
  <T extends CaseEventType>(statuses: readonly ActionStatus[], rule: Rule<T>): Rule<T> =>
  (state, event) =>
    statuses.includes(state.status) ? rule(state, event) : refused(state, "status");

const handOff = (state: CaseState) => to(state, { status: "queued", agent: "handed_off" });
const finish = (state: CaseState) => to(state, { status: "done", agent: "finished" });
// The case waits on the person, and the team has it.
const toPerson = (state: CaseState) =>
  to(state, { status: "waiting_on_user", agent: "handed_off" });

const started: Rule<"started"> = (state) =>
  because("agent_takes_it", to(state, { agent: "working" }));

const requestSent: Rule<"request_sent"> = (state) =>
  because(
    "wait_for_reply",
    to(state, { status: "in_progress", agent: "waiting_reply" }, { kind: "wake" }),
  );

// The timer on a case waiting for a reply: follow up, or, with the follow-ups spent, pass it on.
const followUpDue: Rule<"follow_up_due"> = (state, event) =>
  event.sentSoFar >= AGENT_MAX_FOLLOW_UPS
    ? because("follow_ups_spent", handOff(state))
    : because(
        "follow_ups_left",
        stay(state, { kind: "send", message: "follow_up" }, { kind: "wake" }),
      );

const replyRead: Rule<"reply_read"> = (state, event) => {
  switch (event.outcome) {
    case "done":
      return because("company_did_it", finish(state));
    case "needs_info":
      switch (event.next) {
        // The answer goes out and the case waits again once it has (answer_sent).
        case "answer":
          return because("jane_answers", stay(state, { kind: "send", message: "answer" }));
        case "never_share":
          return because("secret_asked", toPerson(state));
        case "ask":
        case undefined:
          return because(
            "person_asked",
            to(state, { status: "waiting_on_user", agent: "waiting_reply" }),
          );
        default:
          return unreachable(event.next);
      }
    case "needs_person":
      return because("company_wants_person", toPerson(state));
    case "refused":
      return because("company_said_no", handOff(state));
    case "unclear":
      return because("reply_unclear", handOff(state));
    default:
      return unreachable(event.outcome);
  }
};

const callRead: Rule<"call_read"> = (state, event) => {
  switch (event.result) {
    case "lowered":
      return because("price_lowered", finish(state));
    case "offer":
      return because(
        "offer_for_person",
        to(state, { status: "waiting_on_user", agent: "confirming" }),
      );
    case "needs_person":
      return because("company_wants_person", toPerson(state));
    case "refused":
      return because("company_said_no", handOff(state));
    case "no_answer":
      return because("nobody_answered", handOff(state));
    case "price_check":
      return because("price_needs_check", handOff(state));
    case "unclear":
      return because("reply_unclear", handOff(state));
    default:
      return unreachable(event.result);
  }
};

const answerSent: Rule<"answer_sent"> = (state, event) => {
  const next = to(state, { status: "in_progress", agent: "waiting_reply" }, { kind: "wake" });
  // Their own answer moved the status as it was taken (answer_given): they are told once it left.
  return because(
    "wait_for_reply",
    event.by === "owner" && !next.effects.some((e) => e.kind === "tell_person")
      ? { ...next, effects: [...next.effects, { kind: "tell_person" }] }
      : next,
  );
};

const answerGiven: Rule<"answer_given"> = when(["waiting_on_user"], (state) =>
  because(
    "send_persons_answer",
    stay({ ...state, status: "in_progress" }, { kind: "send", message: "answer" }),
  ),
);

const answerReleased: Rule<"answer_released"> = when(["in_progress"], (state) =>
  because("back_with_person", stay({ ...state, status: "waiting_on_user" })),
);

const refundSeen: Rule<"refund_seen"> = (state) =>
  state.status === "done"
    ? because("money_after_done", stay(state))
    : because(
        "money_came_back",
        to(state, { status: "done", agent: state.agent === null ? null : "finished" }),
      );

// The team has it now: moving the status takes it off the agent.
const teamChanged: Rule<"team_changed"> = (state, event) =>
  because(
    "team_set_status",
    stay({
      status: event.to,
      agent: event.to !== state.status && state.agent !== null ? "handed_off" : state.agent,
    }),
  );

const savingChecked: Rule<"saving_checked"> = when(["done"], (state) =>
  because("saving_looked_at", stay(state)),
);

// Facts that change nothing and can be true of any case: a reply kept unread.
const kept = <T extends CaseEventType>(): Row<T> =>
  row<T>(same, same, same, same, same, same, same);

// A practice negotiation: Jane's rules weighed a vendor's reply (src/lib/practice/jane/decide.ts) and
// the event says which way it went.
const offerRead: Rule<"offer_read"> = (state, event) => {
  switch (event.next) {
    case "accept":
      return because("offer_taken", stay(state, { kind: "send", message: "answer" }));
    case "ask_owner":
      return because(
        "offer_for_person",
        to(state, { status: "waiting_on_user", agent: "confirming" }),
      );
    case "push_back":
      return because("offer_pushed_back", stay(state, { kind: "send", message: "answer" }));
    case "call":
      return because("ladder_call", stay(state, { kind: "send", message: "answer" }));
    case "hand_off":
      return because("owner_has_it", toPerson(state));
    default:
      return unreachable(event.next);
  }
};
// The owner answered an offer that was theirs: yes goes out as an acceptance, no closes the case.
const offerDecided: Rule<"offer_decided"> = when(["waiting_on_user"], (s, e) =>
  e.accepted
    ? because(
        "owner_accepts",
        to(s, { status: "in_progress", agent: "working" }, { kind: "send", message: "answer" }),
      )
    : because("offer_declined", to(s, { status: "failed", agent: "finished" })),
);
// The acceptance has left: the case waits for the bill that should show the price.
const acceptanceSent: Rule<"acceptance_sent"> = (s) =>
  because(
    "waiting_for_next_bill",
    to(s, { status: "in_progress", agent: "switching" }, { kind: "wake" }),
  );
// The next bill is in: it shows the price, or it doesn't and the owner has it.
const billChecked: Rule<"bill_checked"> = when(["in_progress"], (s, e) =>
  e.result === "proven"
    ? because("price_lowered", finish(s))
    : because("price_not_applied", toPerson(s)),
);

// What the rows below do, where one line says it.
const givenBack: Rule<"start_failed"> = (s) =>
  because("agent_gives_it_back", to(s, { agent: null }));
const writeRequest: Rule<"request_due"> = (s) =>
  because("write_to_company", stay(s, { kind: "send", message: "request" }));
const handedOver: Rule<"handed_off"> = (s) => because("team_takes_it", handOff(s));
const personCancels: Rule<"self_cancel_asked"> = (s) =>
  because("person_cancels", to(s, { status: "waiting_on_user", agent: "confirming" }));
const saidCancelled: Rule<"self_cancel_reported"> = when(["waiting_on_user"], (s) =>
  because("watch_for_charge", to(s, { status: "in_progress" })),
);
const confirmed: Rule<"cancel_confirmed"> = (s) => because("no_further_charge", finish(s));
const chargedAgain: Rule<"cancel_charged"> = (s) => because("charged_again", toPerson(s));
const reminded: Rule<"cancel_reminded"> = (s) =>
  because("person_still_to_cancel", to(s, { status: "waiting_on_user" }));
const switchAsked: Rule<"switch_asked"> = (s) =>
  because("person_switches", to(s, { status: "waiting_on_user", agent: "switching" }));
const switchBound: Rule<"switch_bound"> = (s) =>
  because("partner_bound_it", to(s, { status: "in_progress", agent: "switching" }));
const switched: Rule<"switch_confirmed"> = (s) => because("switch_showed", finish(s));
const takenToRead: Rule<"reply_taken"> = (s) =>
  because("reply_being_read", to(s, { agent: "working" }));
const releasedUnread: Rule<"reply_released"> = (s) =>
  because("wait_again", to(s, { agent: "waiting_reply" }));
const offerAnswered: Rule<"offer_answered"> = when(["waiting_on_user"], (s, e) =>
  e.accepted
    ? because("offer_accepted", handOff(s))
    : because("offer_declined", to(s, { status: "failed", agent: "finished" })),
);
const resumed: Rule<"resumed"> = when(["queued"], (s) =>
  because("agent_takes_it_back", to(s, { agent: "working" })),
);
const finished: Rule<"finished"> = (s) => because("finished", finish(s));

// prettier-ignore
const RULES: { [T in CaseEventType]: Row<T> } = {
  //                       none      working       waiting_reply   confirming     switching   handed_off  finished
  started:             row(started,  no,           no,             no,            no,         no,         no),
  start_failed:        row(no,       givenBack,    no,             no,            no,         no,         no),
  request_due:         row(no,       writeRequest, no,             no,            no,         no,         no),
  request_sent:        row(no,       requestSent,  no,             no,            no,         no,         no),
  follow_up_due:       row(no,       no,           when(["in_progress"], followUpDue), no, no, no,        no),
  // A follow-up that has left is on record whatever the case did while it went.
  follow_up_sent:      row(no,       same,         same,           same,          same,       same,       same),
  send_failed:         row(no,       same,         same,           same,          same,       same,       same),
  // Only where an email can be decided on: a request or an answer (working), a follow-up (waiting).
  send_started:        row(no,       same,         same,           no,            no,         no,         no),
  late_send:           row(no,       same,         same,           same,          same,       same,       same),
  handed_off:          row(no,       handedOver,   handedOver,     handedOver,    handedOver, no,         no),
  self_cancel_asked:   row(no,       personCancels, no,            no,            no,         no,         no),
  self_cancel_reported: row(no,      no,           no,             saidCancelled, no,         no,         no),
  cancel_confirmed:    row(no,       no,           no,             confirmed,     no,         no,         no),
  cancel_charged:      row(no,       no,           no,             chargedAgain,  no,         no,         no),
  cancel_reminded:     row(no,       no,           no,             reminded,      no,         no,         no),
  switch_asked:        row(no,       switchAsked,  no,             no,            no,         no,         no),
  switch_bound:        row(no,       switchBound,  no,             no,            no,         no,         no),
  switch_confirmed:    row(no,       no,           no,             no,            switched,   no,         no),
  reply_kept:          kept(),
  reply_taken:         row(no,       no,           takenToRead,    no,            no,         no,         no),
  reply_read:          row(no,       replyRead,    no,             no,            no,         no,         no),
  reply_released:      row(no,       releasedUnread, no,           no,            no,         no,         no),
  answer_given:        row(no,       answerGiven,  answerGiven,    no,            no,         no,         no),
  answer_released:     row(no,       answerReleased, answerReleased, no,          no,         no,         no),
  answer_sent:         row(no,       answerSent,   answerSent,     no,            no,         no,         no),
  call_read:           row(no,       callRead,     no,             no,            no,         no,         no),
  offer_answered:      row(no,       no,           no,             offerAnswered, no,         no,         no),
  offer_read:          row(no,       offerRead,    no,             no,            no,         no,         no),
  offer_decided:       row(no,       no,           no,             offerDecided,  no,         no,         no),
  acceptance_sent:     row(no,       acceptanceSent, no,           no,            no,         no,         no),
  bill_checked:        row(no,       no,           no,             no,            billChecked, no,        no),
  resumed:             row(no,       no,           no,             no,            no,         resumed,    no),
  refund_seen:         row(refundSeen, refundSeen, refundSeen,     refundSeen,    refundSeen, refundSeen, refundSeen),
  saving_checked:      row(savingChecked, savingChecked, savingChecked, savingChecked, savingChecked, savingChecked, savingChecked),
  team_changed:        row(teamChanged, teamChanged, teamChanged,  teamChanged,   teamChanged, teamChanged, teamChanged),
  finished:            row(finished, finished,     no,             no,            no,         no,         no),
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

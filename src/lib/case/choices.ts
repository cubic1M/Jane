import type { ActionStatus, DecisionSource } from "@/generated/prisma/client";
import type { AiPart, Decider, Decision, Fact } from "./decisions";
import type {
  CallRead,
  CaseChannel,
  HandOffWhy,
  QuestionNext,
  ReplyKept,
  ReplyOutcome,
  SavingState,
  SendKind,
  SendVia,
} from "./events";

// Every decision the engine makes, as the record keeps it: the options it chose among, which a
// rule ruled out and by what, the one chosen, and the facts it was chosen on. Pure. These describe
// the choice the engine has just made; they make none themselves.
//
// For a hand-off, why[0] is always the hand-off's own code, the one on the case's event.

type Blocked<T extends string> = Partial<Record<T, string>>;

// A figure that isn't whole is rounded, not refused: a record must never be what stops a case.
const whole = (facts: Record<string, Fact>): Record<string, Fact> =>
  Object.fromEntries(
    Object.entries(facts).map(([key, value]) => {
      if (typeof value !== "number") return [key, value];
      const rounded = Math.round(value);
      return [key, Number.isSafeInteger(rounded) ? rounded : null];
    }),
  );

function decided<const T extends string>(
  point: string,
  all: readonly T[],
  chosen: NoInfer<T>,
  blocked: Blocked<NoInfer<T>>,
  why: string[],
  facts: Record<string, Fact> = {},
  { by = "code", ai = null }: { by?: Decider; ai?: AiPart | null } = {},
): Decision {
  return {
    point,
    options: all.map((code) => ({
      code,
      open: blocked[code] === undefined,
      blockedBy: blocked[code] ?? null,
    })),
    chosen,
    why,
    by,
    facts: whole(facts),
    ai,
  };
}

// These options, all ruled out by one rule.
const ruledOut = <T extends string>(options: readonly T[], rule: string): Blocked<T> =>
  Object.fromEntries(options.map((o) => [o, rule])) as Blocked<T>;

// --- Taking it on ---

// Why a yes from a source that is held back wasn't taken on at once.
const HELD_BECAUSE: Partial<Record<DecisionSource, string>> = {
  rule: "approved_by_a_rule",
  link: "approved_outside_app",
};

export function takeOn(source: DecisionSource, holdHours: number): Decision {
  const all = ["start_now", "hold"] as const;
  const facts = { approvedFrom: source, holdHours };
  // Only the sources in AGENT_HOLD_HOURS are held; for the rest nothing is said of where it came from.
  return holdHours
    ? decided(
        "take_on",
        all,
        "hold",
        { start_now: HELD_BECAUSE[source] ?? "this_source_is_held" },
        ["time_to_take_it_back"],
        facts,
      )
    : decided(
        "take_on",
        all,
        "start_now",
        { hold: "no_hold_for_this_source" },
        ["no_hold_for_this_source"],
        facts,
      );
}

// --- How the case goes ---

const STEPS = ["email", "own_cancel", "switch", "insurance_switch", "call", "team"] as const;
type Step = (typeof STEPS)[number];

// What kind of request it is, which says which ways are open to it at all.
export type Route = "email" | "switch" | "insurance_switch" | "call";

const ROUTE_STEPS: Record<Route, readonly Step[]> = {
  email: ["email", "own_cancel"],
  switch: ["switch"],
  insurance_switch: ["insurance_switch"],
  call: ["call"],
};

// Why a way that isn't this kind of request's is ruled out.
function elsewhere(route: Route, step: Step): string {
  if (step === "switch" || step === "insurance_switch") return "no_switch_chosen";
  if (step === "call") return "not_a_phone_request";
  return route === "call" ? "handled_by_phone" : "person_chose_a_switch";
}

type Context = { facts?: Record<string, Fact>; ai?: AiPart | null };

function nextStep(
  route: Route,
  chosen: Step,
  why: string[],
  routeBlocked: Blocked<Step>,
  { facts = {}, ai = null }: Context,
): Decision {
  const blocked: Blocked<Step> = {};
  for (const step of STEPS) {
    if (step !== "team" && !ROUTE_STEPS[route].includes(step)) {
      blocked[step] = elsewhere(route, step);
    }
  }
  Object.assign(blocked, routeBlocked);
  return decided("next_step", STEPS, chosen, blocked, why, { kind: route, ...facts }, { ai });
}

// Jane does it itself, one way.
export function goAhead(
  step: "email" | "own_cancel" | "switch" | "insurance_switch" | "call",
  context: Context = {},
): Decision {
  const route: Route = step === "own_cancel" ? "email" : step;
  const why: Record<typeof step, string> = {
    email: "can_write_to_them",
    own_cancel: "cancels_only_from_own_account",
    switch: "person_chose_a_switch",
    insurance_switch: "partner_can_bind_it",
    call: "call_script_passed",
  };
  const rivals: Blocked<Step> =
    step === "email"
      ? { own_cancel: "does_not_apply" }
      : step === "own_cancel"
        ? { email: "cancels_only_from_own_account" }
        : {};
  return nextStep(route, step, [why[step]], { ...rivals, team: "jane_can_do_it" }, context);
}

// Jane can't, so the team gets it.
export function toTeam(route: Route, why: HandOffWhy, context: Context = {}): Decision {
  const blocked: Blocked<Step> = {};
  for (const step of ROUTE_STEPS[route]) blocked[step] = why;
  // The person's own cancel is looked at only after these: it was not weighed, or, once the
  // address was looked for, it did not apply.
  if (route === "email") {
    blocked.own_cancel = why === "no_support_email" ? "does_not_apply" : "not_weighed_yet";
  }
  // Nothing at all may be done for a real account.
  if (why === "real_account") for (const step of STEPS) if (step !== "team") blocked[step] = why;
  return nextStep(route, "team", [why], blocked, context);
}

// --- The message, before it goes ---

const MESSAGE = ["send", "team"] as const;

export function messagePassed({ facts = {}, ai = null }: Context = {}): Decision {
  return decided(
    "message_check",
    MESSAGE,
    "send",
    { team: "message_passed_checks" },
    ["message_passed_checks"],
    facts,
    { ai },
  );
}

export function messageStopped(
  why: "message_check" | "not_email",
  { facts = {}, ai = null }: Context = {},
): Decision {
  return decided("message_check", MESSAGE, "team", { send: why }, [why], facts, { ai });
}

// --- The wait for a reply ---

export function timer(sentSoFar: number, limit: number, chosen: "follow_up" | "team"): Decision {
  const all = ["follow_up", "team"] as const;
  const facts = { sentSoFar, limit, channel: "email" };
  return chosen === "team"
    ? decided("timer", all, "team", { follow_up: "follow_ups_spent" }, ["no_reply"], facts)
    : decided("timer", all, "follow_up", { team: "follow_ups_left" }, ["follow_ups_left"], facts);
}

// --- The send mark (src/lib/agent/send-mark.ts) ---

const MARK = ["send", "record", "ask_a_person", "skip"] as const;

export type MarkFacts = {
  send: SendKind;
  via: SendVia;
  // Tries already marked, and how many of those the provider plainly refused.
  earlierTries: number;
  refusedTries: number;
};

export function sendMark(
  chosen: (typeof MARK)[number],
  facts: MarkFacts,
  { sameKeyStillGood = false }: { sameKeyStillGood?: boolean } = {},
): Decision {
  const clear = sameKeyStillGood ? "same_key_still_good" : "no_earlier_try_in_doubt";
  const table: Record<typeof chosen, { why: string[]; blocked: Blocked<(typeof MARK)[number]> }> = {
    send: {
      why: [clear],
      blocked: { record: clear, ask_a_person: clear, skip: "case_still_wants_it" },
    },
    record: {
      why: ["provider_has_it"],
      blocked: {
        send: "may_have_gone",
        ask_a_person: "provider_has_it",
        skip: "provider_has_it",
      },
    },
    ask_a_person: {
      why: ["send_unknown", "provider_cannot_find_it"],
      blocked: {
        send: "may_have_gone",
        record: "provider_cannot_find_it",
        skip: "may_have_gone",
      },
    },
    skip: {
      why: ["case_moved_on"],
      blocked: {
        send: "case_moved_on",
        record: clear,
        ask_a_person: clear,
      },
    },
  };
  const { why, blocked } = table[chosen];
  return decided("send_mark", MARK, chosen, blocked, why, { ...facts });
}

// A queued email the case no longer calls for.
export function noLongerWanted(send: SendKind): Decision {
  return decided(
    "still_wanted",
    ["send", "skip"],
    "skip",
    { send: "case_moved_on" },
    ["case_moved_on"],
    { send },
  );
}

// --- Giving up part-way ---

// The account has real data now: asked again at the moment of sending.
export function realAccount(send: SendKind): Decision {
  return decided(
    "account_check",
    ["send", "team"],
    "team",
    { send: "real_account" },
    ["real_account"],
    { send },
  );
}

export function sendGaveUp(send: SendKind, tries: number, limit: number): Decision {
  return decided(
    "last_try",
    ["try_again", "team"],
    "team",
    { try_again: "tries_spent" },
    ["send_failed"],
    { send, tries, limit },
  );
}

export function readingGaveUp(tries: number, limit: number): Decision {
  return decided(
    "reading_failed",
    ["try_again", "team"],
    "team",
    { try_again: "tries_spent" },
    ["unread_reply"],
    { tries, limit },
  );
}

export function detailGone(factsAsked: string[]): Decision {
  return decided(
    "answer_check",
    ["answer", "team"],
    "team",
    { answer: "detail_gone" },
    ["cannot_answer"],
    { factsAsked },
  );
}

// --- Something came in ---

const INCOMING = ["take", "keep"] as const;

export function taken(channel: CaseChannel, { again = false } = {}): Decision {
  const why = again ? "reading_it_again" : "waiting_for_it";
  return decided("incoming", INCOMING, "take", { keep: why }, [why], { channel });
}

export function keptUnread(
  channel: CaseChannel,
  why: ReplyKept,
  facts: Record<string, Fact> = {},
): Decision {
  return decided("incoming", INCOMING, "keep", { take: why }, [why], { channel, ...facts });
}

// --- How a reply was read, and what follows ---

const PLAIN = ["done", "refused", "needs_person", "unclear"] as const;
const QUESTION = ["answer", "ask", "never_share"] as const;
const READINGS = [...PLAIN, ...QUESTION];

export type ReadingFacts = {
  source: "llm" | "rules";
  // Why the word rules read it, when they did.
  rulesBecause?: "sample_person" | "ai_off" | "ai_answer_not_used";
  ai: AiPart | null;
};

function readingDecision(
  { source, rulesBecause, ai }: ReadingFacts,
  chosen: (typeof READINGS)[number],
  blocked: Blocked<(typeof READINGS)[number]>,
  why: string[],
  facts: Record<string, Fact>,
): Decision {
  const reader =
    source === "llm"
      ? ["read_by_ai"]
      : ["read_by_word_rules", ...(rulesBecause ? [rulesBecause] : [])];
  // The reader decides what the reply said. What follows a question (answer it, ask the person,
  // share nothing) is the rules' choice, so it is code's whoever read it: the reader stays in the
  // reasons and in the AI part.
  const readingIsTheDecision = (PLAIN as readonly string[]).includes(chosen);
  return decided("reading", READINGS, chosen, blocked, [...why, ...reader], facts, {
    by: source === "llm" && readingIsTheDecision ? "ai" : "code",
    ai,
  });
}

// The reply said something other than a question.
export function readPlain(
  how: ReadingFacts,
  outcome: Exclude<ReplyOutcome, "needs_info">,
): Decision {
  const because: Record<typeof outcome, string> = {
    done: "company_did_it",
    refused: "company_said_no",
    needs_person: "company_wants_the_person",
    unclear: "not_understood",
  };
  return readingDecision(
    how,
    outcome,
    ruledOut(QUESTION, "no_question_asked"),
    [because[outcome]],
    { outcome },
  );
}

export type QuestionFacts = {
  // What the question asked for: details Jane could know, something it never shares, or neither.
  asked: "facts" | "never" | "unknown";
  factsAsked: string[];
  // Whether Jane has every detail asked for.
  knowsThem: boolean;
  answersSoFar: number;
  answerLimit: number;
};

// The reply asked a question: Jane answers it, asks the person, or shares nothing.
export function readQuestion(how: ReadingFacts, next: QuestionNext, q: QuestionFacts): Decision {
  const asked: Blocked<(typeof READINGS)[number]> = ruledOut(PLAIN, "they_asked_a_question");
  const cannotAnswer = q.asked !== "facts" || !q.knowsThem ? "jane_does_not_know" : "answers_spent";
  const table: Record<QuestionNext, { why: string; blocked: typeof asked }> = {
    answer: {
      why: "jane_knows_the_answer",
      blocked: { ask: "jane_knows_the_answer", never_share: "nothing_secret_asked" },
    },
    ask: {
      why: cannotAnswer,
      blocked: { answer: cannotAnswer, never_share: "nothing_secret_asked" },
    },
    never_share: {
      why: "asked_for_a_secret",
      blocked: { answer: "asked_for_a_secret", ask: "asked_for_a_secret" },
    },
  };
  const { why, blocked } = table[next];
  return readingDecision(how, next, { ...asked, ...blocked }, [why], {
    outcome: "needs_info",
    ...q,
  });
}

// --- The person's own answers ---

export function ownerAnswered(): Decision {
  return decided(
    "owner_answer",
    ["answer", "leave_it"],
    "answer",
    {},
    ["person_answered"],
    // What their words were held to before they could go under Jane's name.
    {
      passed: ["no_advice_or_promise", "no_long_number", "no_other_contact", "under_hourly_limit"],
    },
    { by: "owner" },
  );
}

export function ownerOnOffer(accepted: boolean): Decision {
  return decided(
    "owner_offer",
    ["accept", "decline"],
    accepted ? "accept" : "decline",
    {},
    [accepted ? "person_accepted" : "person_declined"],
    {},
    { by: "owner" },
  );
}

// --- How a call was read ---

const CALLS = [
  "lowered",
  "offer",
  "needs_person",
  "refused",
  "no_answer",
  "price_check",
  "unclear",
] as const satisfies readonly CallRead[];

export type CallFacts = {
  // What the call provider said happened.
  heard: string;
  monthlyCents: number | null;
  newMonthlyCents: number | null;
  acceptsSimpleOffers: boolean;
  withinTheirLimit: boolean;
  // A new price under this share of the old one isn't believed without a person's check.
  lowestBelievedPercent: number;
};

export function callRead(result: CallRead, facts: CallFacts): Decision {
  // They said the price came down, but there is no new price, no old one, or it isn't lower.
  const noPrice = result === "unclear" && facts.heard === "lowered";
  const why: Record<CallRead, string> = {
    lowered: facts.withinTheirLimit ? "offer_within_their_limit" : "price_lowered",
    offer: "offer_needs_their_yes",
    needs_person: "company_wants_the_person",
    refused: "company_said_no",
    no_answer: "nobody_picked_up",
    price_check: "price_too_low_to_believe",
    unclear: noPrice ? "price_missing_or_not_lower" : "not_understood",
  };
  const blocked: Blocked<CallRead> = ruledOut<CallRead>(
    CALLS.filter((c) => c !== result),
    "not_what_was_heard",
  );
  if (noPrice) blocked.lowered = "price_missing_or_not_lower";
  if (result === "price_check") blocked.lowered = "price_too_low_to_believe";
  if (result === "lowered") {
    blocked.price_check = "price_is_believable";
    if (facts.withinTheirLimit) blocked.offer = "offer_within_their_limit";
  }
  return decided("call_reading", CALLS, result, blocked, [why[result]], { ...facts });
}

// --- The watches on the person's account ---

const CANCEL = ["confirmed", "charged_after_cancel", "remind", "wait"] as const;

export type CancelFacts = {
  saidTheyCancelled: boolean;
  chargedOn: string | null;
};

export function cancelWatch(chosen: (typeof CANCEL)[number], facts: CancelFacts): Decision {
  type C = (typeof CANCEL)[number];
  const table: Record<C, { why: string; blocked: Blocked<C> }> = {
    confirmed: {
      why: "no_charge_since",
      blocked: {
        charged_after_cancel: "no_charge_since",
        remind: "no_charge_since",
        wait: "transactions_are_recent",
      },
    },
    charged_after_cancel: {
      why: "charged_after_they_cancelled",
      blocked: {
        confirmed: "charged_again",
        remind: "they_said_they_cancelled",
        wait: "charged_again",
      },
    },
    remind: {
      why: "still_being_charged",
      blocked: {
        confirmed: "charged_again",
        charged_after_cancel: "never_said_they_cancelled",
        wait: "charged_again",
      },
    },
    wait: {
      why: "transactions_too_old",
      blocked: {
        confirmed: "transactions_too_old",
        charged_after_cancel: "no_charge_seen",
        remind: "no_charge_seen",
      },
    },
  };
  const { why, blocked } = table[chosen];
  return decided("cancel_watch", CANCEL, chosen, blocked, [why], { ...facts });
}

const SWITCH = ["switched", "team", "keep_watching"] as const;

export function switchSeen(facts: Record<string, Fact>): Decision {
  return decided(
    "switch_watch",
    SWITCH,
    "switched",
    { team: "it_happened", keep_watching: "it_happened" },
    ["it_happened"],
    facts,
  );
}

export function switchToTeam(
  why: "switch_new_service" | "switch_not_seen" | "payment_late" | "payment_failed",
  facts: Record<string, Fact>,
): Decision {
  return decided(
    "switch_watch",
    SWITCH,
    "team",
    { switched: why, keep_watching: why },
    [why],
    facts,
  );
}

export type RefundFacts = {
  expectedCents: number;
  cameBackCents: number;
  credits: number;
  enoughFromPercent: number;
};

export function refundCounted(closing: boolean, facts: RefundFacts): Decision {
  const all = ["count_and_close", "count"] as const;
  return closing
    ? decided(
        "refund_check",
        all,
        "count_and_close",
        { count: "case_still_open" },
        ["enough_came_back"],
        { ...facts },
      )
    : decided(
        "refund_check",
        all,
        "count",
        { count_and_close: "already_done" },
        ["enough_came_back"],
        { ...facts },
      );
}

const SAVING = ["verified", "held", "not_seen", "done"] as const satisfies readonly SavingState[];

// How the saving stood before: seen, holding, or nothing was recorded.
export type SavingBefore = "verified" | "held" | "none";

export function savingChecked(
  to: SavingState,
  facts: { cents: number; before: SavingBefore; graceDays: number },
): Decision {
  const table: Record<SavingState, { why: string; blocked: Blocked<SavingState> }> = {
    verified: {
      why: "shows_in_transactions",
      blocked: {
        held: "not_held_long_enough",
        not_seen: "shows_in_transactions",
        done: "shows_in_transactions",
      },
    },
    held: {
      why: "still_showing_later",
      blocked: {
        verified: "held_long_enough",
        not_seen: "shows_in_transactions",
        done: "shows_in_transactions",
      },
    },
    not_seen: {
      why: "not_in_transactions",
      blocked: {
        verified: "not_in_transactions",
        held: "not_in_transactions",
        done: facts.before === "none" ? "it_never_showed" : "marked_as_not_showing",
      },
    },
    done: {
      why: "no_longer_in_transactions",
      blocked: {
        verified: "no_longer_in_transactions",
        held: "no_longer_in_transactions",
        not_seen: "not_marked_as_not_showing",
      },
    },
  };
  const { why, blocked } = table[to];
  return decided("saving_check", SAVING, to, blocked, [why], { ...facts });
}

// --- The team ---

const STATUSES = [
  "queued",
  "in_progress",
  "waiting_on_user",
  "done",
  "failed",
] as const satisfies readonly ActionStatus[];

export function teamSet(from: ActionStatus, to: ActionStatus, agentHadIt: boolean): Decision {
  return decided(
    "team_status",
    STATUSES,
    to,
    { [from]: "already_that" } as Blocked<ActionStatus>,
    ["team_chose_it"],
    { from, agentHadIt },
    { by: "team" },
  );
}

import { TEAM_STATUS_LABELS } from "@/lib/action-status";
import { formatCents } from "@/lib/money";
import type { AiPart, Decider, Fact } from "./decisions";
import type { CaseState } from "./events";
import type { Effect, Reason } from "./transition";
import { HANDED, KEPT } from "./words";

// A decision record and a step of the rule table in plain words, for the team's page. Pure. The
// records hold codes only; every code the engine writes has its words here
// (decision-words.test.ts), and one written by newer code is shown as itself, spaced out.

// A record is read back from the database, so nothing about it is taken for granted: a code that
// isn't text is shown as text, and a name that is also a built-in one ("constructor") isn't a word.
const spaced = (code: string) => code.replaceAll("_", " ");
const asText = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;
const word = (words: Record<string, string>, code: unknown) => {
  const text = asText(code);
  return Object.hasOwn(words, text) ? words[text]! : spaced(text);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// What was being decided, and what each option was.
export const DECISIONS: Record<string, { question: string; options: Record<string, string> }> = {
  take_on: {
    question: "Start now, or hold it?",
    options: { start_now: "Start now", hold: "Hold it back a while" },
  },
  next_step: {
    question: "How should this be done?",
    options: {
      email: "Email the company",
      own_cancel: "Ask the person to cancel on the company's page",
      switch: "Ask the person to switch",
      insurance_switch: "Have the insurance partner bind it",
      call: "Call the company",
      team: "Pass it to the team",
    },
  },
  message_check: {
    question: "Is the message safe to send?",
    options: { send: "Send it", team: "Pass it to the team" },
  },
  timer: {
    question: "No reply yet: follow up?",
    options: { follow_up: "Send a follow-up", team: "Pass it to the team" },
  },
  send_mark: {
    question: "Send the email?",
    options: {
      send: "Send it",
      record: "Count it as already sent",
      ask_a_person: "Ask a person to check",
      skip: "Don't send it",
    },
  },
  still_wanted: {
    question: "Is this email still wanted?",
    options: { send: "Send it", skip: "Don't send it" },
  },
  account_check: {
    question: "May Jane write for this account?",
    options: { send: "Send it", team: "Pass it to the team" },
  },
  last_try: {
    question: "The email didn't send: try again?",
    options: { try_again: "Try again", team: "Pass it to the team" },
  },
  reading_failed: {
    question: "The reply couldn't be read: try again?",
    options: { try_again: "Try again", team: "Pass it to the team" },
  },
  answer_check: {
    question: "Can Jane still answer them?",
    options: { answer: "Answer them", team: "Pass it to the team" },
  },
  incoming: {
    question: "A message came in: read it?",
    options: { take: "Read it", keep: "Keep it, unread" },
  },
  reading: {
    question: "What did the reply say?",
    options: {
      done: "They did it",
      refused: "They said no",
      needs_person: "They want the person",
      unclear: "Can't tell",
      answer: "They asked something, and Jane answers",
      ask: "They asked something, so ask the person",
      never_share: "They asked for a secret, so share nothing",
    },
  },
  owner_answer: {
    question: "Answer the company?",
    options: { answer: "Answer them", leave_it: "Leave it" },
  },
  owner_offer: {
    question: "Take the offer?",
    options: { accept: "Take it", decline: "Turn it down" },
  },
  call_reading: {
    question: "What came of the call?",
    options: {
      lowered: "The price came down",
      offer: "An offer for the person to decide",
      needs_person: "They want the person",
      refused: "They said no",
      no_answer: "Nobody picked up",
      price_check: "A price to check first",
      unclear: "Can't tell",
    },
  },
  cancel_watch: {
    question: "Did the cancellation work?",
    options: {
      confirmed: "Yes, it's cancelled",
      charged_after_cancel: "Charged anyway: pass it to the team",
      remind: "Still charged: remind the person",
      wait: "Look again in a week",
    },
  },
  switch_watch: {
    question: "Did the switch happen?",
    options: {
      switched: "Yes, it happened",
      team: "Pass it to the team",
      keep_watching: "Keep watching",
    },
  },
  refund_check: {
    question: "Did the money come back?",
    options: { count_and_close: "Count it and close the case", count: "Count it" },
  },
  saving_check: {
    question: "Does the saving show?",
    options: {
      verified: "It shows",
      held: "It's still holding",
      not_seen: "It isn't showing",
      done: "It no longer shows",
    },
  },
  team_status: { question: "What status should it have?", options: TEAM_STATUS_LABELS },
  // A practice negotiation.
  offer: {
    question: "What should Jane do about the vendor's reply?",
    options: {
      accept: "Accept the offer",
      ask_owner: "Ask the owner for a yes or no",
      push_back: "Push back",
      call: "Move to a call",
      hand_off: "Hand it to the owner",
    },
  },
  bill_check: {
    question: "Does next month's bill show the price?",
    options: { proven: "Yes, it shows", not_applied: "No, it isn't applied" },
  },
};

// Why something was chosen, or the rule that ruled something out.
export const RULES: Record<string, string> = {
  ...HANDED,
  ...KEPT,
  approved_outside_app: "the yes came from outside the app",
  approved_by_a_rule: "a standing rule gave the yes",
  this_source_is_held: "a yes from this source is held back",
  no_hold_for_this_source: "a yes from this source isn't held back",
  time_to_take_it_back: "the person gets time to take the yes back",
  no_switch_chosen: "the person didn't choose a switch",
  not_a_phone_request: "this kind of request isn't done by phone",
  handled_by_phone: "this kind of request is done by phone",
  person_chose_a_switch: "the person chose to switch",
  can_write_to_them: "there's an address to write to",
  cancels_only_from_own_account: "they only cancel from the person's own account",
  partner_can_bind_it: "an insurance partner can bind it",
  call_script_passed: "the call script passed the checks",
  does_not_apply: "it doesn't apply to this request",
  not_weighed_yet: "the rules stopped before they got to this one",
  jane_can_do_it: "Jane can do it itself",
  message_passed_checks: "the message passed the checks",
  follow_ups_spent: "every follow-up has been sent",
  follow_ups_left: "there are follow-ups left",
  same_key_still_good: "the mail provider would refuse a second copy",
  no_earlier_try_in_doubt: "no earlier try is in doubt",
  case_still_wants_it: "the case still calls for it",
  provider_has_it: "the mail provider already has it",
  may_have_gone: "an earlier try may have sent it",
  provider_cannot_find_it: "the mail provider can't find it",
  case_moved_on: "the case has moved on",
  tries_spent: "every try has been used",
  detail_gone: "the detail they asked for is gone",
  reading_it_again: "an earlier reading didn't finish",
  waiting_for_it: "the case was waiting for it",
  read_by_ai: "the AI read it",
  read_by_word_rules: "plain word rules read it",
  sample_person: "sample people are never sent to the AI",
  ai_off: "the AI isn't on",
  ai_answer_not_used: "the AI's answer couldn't be used",
  no_question_asked: "they didn't ask anything",
  company_did_it: "they say it's done",
  company_said_no: "they said no",
  company_wants_the_person: "they want to hear from the person",
  not_understood: "it doesn't say what happened",
  they_asked_a_question: "they asked a question",
  jane_knows_the_answer: "Jane has every detail they asked for",
  jane_does_not_know: "Jane doesn't have what they asked for",
  answers_spent: "Jane has answered as often as it may",
  nothing_secret_asked: "nothing secret was asked for",
  asked_for_a_secret: "they asked for something Jane never shares",
  person_answered: "the person wrote an answer",
  person_accepted: "the person said yes",
  person_declined: "the person said no",
  offer_within_their_limit: "the offer is within what the person allows",
  price_lowered: "the price came down",
  offer_needs_their_yes: "only the person can accept it",
  nobody_picked_up: "nobody picked up",
  price_too_low_to_believe: "the new price is too low to believe without a check",
  not_what_was_heard: "not what the call said",
  price_is_believable: "the new price is believable",
  no_charge_since: "no charge has come since",
  transactions_are_recent: "the transactions are recent enough to tell",
  charged_after_they_cancelled: "a charge came after the person cancelled",
  charged_again: "a charge came",
  they_said_they_cancelled: "the person said they cancelled",
  still_being_charged: "it's still being charged",
  never_said_they_cancelled: "the person never said they cancelled",
  transactions_too_old: "the transactions are too old to tell",
  no_charge_seen: "no charge was seen",
  it_happened: "it showed in the account",
  case_still_open: "the case is still open",
  enough_came_back: "enough money came back",
  already_done: "the case is already done",
  shows_in_transactions: "it shows in the transactions",
  not_held_long_enough: "not long enough yet to call it holding",
  held_long_enough: "it has lasted long enough to call it holding",
  still_showing_later: "it still shows later on",
  not_in_transactions: "it isn't in the transactions",
  it_never_showed: "it never showed",
  no_longer_in_transactions: "it stopped showing",
  marked_as_not_showing: "it was marked as not showing",
  not_marked_as_not_showing: "it was never marked as not showing",
  price_missing_or_not_lower: "there's no lower price to go on",
  team_chose_it: "the team chose it",
  already_that: "it already had it",
  record_trimmed: "part of this record couldn't be kept",
  // A practice negotiation: what ruled each way out, and why one was taken.
  not_an_offer: "the vendor made no offer",
  nothing_to_push: "there is nothing to push back on",
  not_a_refusal: "the vendor didn't refuse",
  evidence_first: "the bill's own evidence comes before a call",
  evidence_spent: "the bill's evidence was already used, or there is none",
  rounds_left: "there are rounds left",
  rounds_spent: "every round has been used",
  ladder_spent: "every step of the ladder has been tried",
  leaving: "the offer is to leave or cancel",
  less_or_different: "it is less or different service, or no lower price",
  new_contract: "it needs a new contract",
  push_back_first: "Jane pushes back once for the same price without the contract first",
  pushed_back_once: "Jane already pushed back once",
  owner_decides: "only the owner can decide this",
  within_accept_line: "it is at or below the accept line",
  above_accept_line: "it is above the accept line",
  offer_fits: "the offer fits",
  cannot_place_reply: "the reply can't be placed",
  refused: "the vendor said no",
  ladder_evidence: "next on the ladder: the bill's own evidence",
  ladder_call: "next on the ladder: a call",
  leaving_never: "Jane never takes an offer to leave",
  push_back_once: "one push back for the same price without the contract",
  lower_price: "the same service at a lower price",
  price_shown: "the next bill shows the price",
  price_unchanged: "the price on the next bill didn't change",
  price_higher_than_agreed: "the price on the next bill is higher than agreed",
  service_changed: "the service on the next bill changed",
  dated_before_agreement: "the bill is dated before the deal was made",
  price_ends_soon: "the price ends after a few months, so it's the owner's call",
  vendor_not_moving: "the vendor said the same again, or that it is its best",
};

export const FACTS: Record<string, string> = {
  approvedFrom: "Approved from",
  holdHours: "Hours held",
  kind: "Kind of request",
  sampleQuote: "Sample quote",
  switchKind: "Kind of switch",
  hasPhone: "Has a phone number",
  hasTarget: "Has a price to aim for",
  hasPrice: "Has today's price",
  monthlyCents: "Paying a month",
  targetCents: "Aiming for",
  draftedBy: "Message written by",
  failedChecks: "Checks it failed",
  channel: "Channel",
  sentSoFar: "Follow-ups sent",
  limit: "Most allowed",
  send: "Email",
  via: "Mail provider",
  earlierTries: "Earlier tries",
  refusedTries: "Tries the provider refused",
  tries: "Tries",
  verified: "Sender verified",
  fromTheCompany: "From the company",
  outcome: "Read as",
  asked: "They asked for",
  factsAsked: "Details asked for",
  knowsThem: "Jane has them",
  answersSoFar: "Answers Jane has sent",
  answerLimit: "Most answers allowed",
  passed: "Checks passed",
  heard: "The call said",
  newMonthlyCents: "New price a month",
  acceptsSimpleOffers: "Lets Jane accept simple offers",
  withinTheirLimit: "Within their limit",
  lowestBelievedPercent: "Lowest price believed, of the old",
  saidTheyCancelled: "Said they cancelled",
  chargedOn: "Charged on",
  daysWatched: "Days watched",
  daysAllowed: "Days allowed",
  yearlySavingCents: "Saving a year",
  payment: "First payment",
  expectedCents: "Expected back",
  cameBackCents: "Came back",
  credits: "Credits counted",
  enoughFromPercent: "Counts from, of what was expected",
  cents: "Saving",
  before: "Was",
  graceDays: "Days allowed to show",
  from: "Status was",
  agentHadIt: "Jane had it",
  currentCents: "Price now a month",
  acceptCents: "Accept line",
  round: "Reply number",
  maxRounds: "Most replies",
  offerMonthlyCents: "Offered a month",
  offerMonths: "Months it lasts (0: no end)",
  contractMonths: "New contract, months",
  creditCents: "One-time credit",
  feesRemovedCents: "Fees taken off a month",
  oldCents: "Price on the old bill",
  newCents: "Price on the next bill",
  agreedCents: "Agreed a month",
};

// The order facts are read in: the database keeps them in its own.
const ORDER = Object.keys(FACTS);
const place = (key: string) => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);

// Values that are codes and read better in other words.
const VALUES: Record<string, string> = {
  account_digits: "the account's last digits",
  service_address: "the service address",
  identity: "whether Jane is a person",
  needs_info: "a question",
  none: "nothing recorded",
  card: "the card",
  plan: "Jane's plan",
  rule: "a standing rule",
  auto: "an automatic follow-up",
  link: "a one-tap link",
  chat: "the chat",
  llm: "the AI",
  template: "a template",
  request: "the request",
  follow_up: "a follow-up",
  answer: "an answer",
  resend: "Resend",
  agentmail: "AgentMail",
  voice: "phone",
  owner: "the person",
  facts: "details",
  never: "something secret",
  unknown: "something else",
  card_last4: "last 4 card digits",
  account_email: "account email",
  holder_name: "name",
  no_advice_or_promise: "no advice or promise",
  no_long_number: "no long number",
  no_other_contact: "no other contact",
  under_hourly_limit: "under the hourly limit",
};

export function factValue(key: string, value: Fact | unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "not a figure";
    if (/cents$/i.test(key)) return formatCents(Math.round(value));
    return key.endsWith("Percent") ? `${value}%` : String(value);
  }
  if (Array.isArray(value)) {
    return value.length
      ? value.map((v) => (isRecord(v) || Array.isArray(v) ? "?" : word(VALUES, v))).join(", ")
      : "none";
  }
  if (typeof value !== "string") return "can't be shown";
  if (key === "from") return word(TEAM_STATUS_LABELS, value);
  return word(VALUES, value);
}

const WHO: Record<Decider, string> = {
  code: "Jane's rules",
  ai: "The AI",
  owner: "The person",
  team: "The team",
};

// What a reading can lead to when the reply asked a question.
const AFTER_A_QUESTION: readonly string[] = ["answer", "ask", "never_share"];

// Who decided, with no more credit than is due: on a reply that asked a question, whoever read it
// only read it, and Jane's rules chose between answering, asking the person and sharing nothing.
function whoDecided({ point, chosen, decidedBy, why }: DecisionRow): string {
  if (point !== "reading") return word(WHO, decidedBy);
  // Who read it is in the reasons: what is stored as the decider is the rules' for what follows.
  const reader = list<unknown>(why).includes("read_by_ai") ? "The AI" : "Jane's word rules";
  return AFTER_A_QUESTION.includes(asText(chosen))
    ? `${reader} read the reply, Jane's rules chose what follows`
    : reader;
}

const CHECKS_PASSED: Record<string, string> = {
  answered: "it answered",
  readable: "the answer could be read",
  known_outcome: "it picked a known outcome",
  message_checks: "its words passed the message checks",
};

const CHECKS_FAILED: Record<string, string> = {
  answered: "it didn't answer",
  readable: "the answer couldn't be read",
  known_outcome: "it didn't pick a known outcome",
  refused: "it didn't answer",
  invalid: "the answer couldn't be read",
  guardrails: "its words didn't pass the message checks",
};

export type ShownDecision = {
  question: string;
  chosen: string;
  by: string;
  why: string[];
  options: { words: string; chosen: boolean; ruledOutBy: string | null }[];
  facts: { label: string; value: string }[];
  ai: {
    model: string;
    took: string;
    tokens: string | null;
    used: string;
    passed: string[];
    failed: string[];
  } | null;
};

// A row of case_decisions as read back.
export type DecisionRow = {
  point: string;
  options: unknown;
  chosen: string;
  why: unknown;
  decidedBy: string;
  facts: unknown;
  ai: unknown;
};

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

const figure = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

// Whatever is stored, never throws on its shape: what can't be read is left out or named. (A record
// that still can't be shown is the page's to say so: src/lib/case/admin-view.ts.)
export function shownDecision(row: DecisionRow): ShownDecision {
  const known = Object.hasOwn(DECISIONS, asText(row.point)) ? DECISIONS[row.point] : undefined;
  const option = (code: unknown) => word(known?.options ?? {}, code);
  const ai = isRecord(row.ai) ? (row.ai as Partial<Record<keyof AiPart, unknown>>) : null;
  return {
    question: known?.question ?? spaced(asText(row.point)),
    chosen: option(row.chosen),
    by: whoDecided(row),
    why: list<unknown>(row.why).map((code) => word(RULES, code)),
    options: list<unknown>(row.options).flatMap((o) =>
      isRecord(o) && typeof o.code === "string"
        ? [
            {
              words: option(o.code),
              chosen: o.code === row.chosen,
              ruledOutBy: o.open === true ? null : word(RULES, o.blockedBy),
            },
          ]
        : [],
    ),
    facts: Object.entries(isRecord(row.facts) ? row.facts : {})
      .sort(([a], [b]) => place(a) - place(b))
      .map(([key, value]) => ({ label: word(FACTS, key), value: factValue(key, value) })),
    ai: ai
      ? {
          model: asText(ai.model, "unknown model"),
          took: figure(ai.ms) ? `${(ai.ms / 1000).toFixed(1)} seconds` : "unknown",
          tokens:
            figure(ai.inputTokens) && figure(ai.outputTokens)
              ? `${ai.inputTokens} in, ${ai.outputTokens} out`
              : null,
          used: ai.used === true ? "Its answer was used" : "Its answer wasn't used: a rule decided",
          passed: list<unknown>(ai.passed).map((c) => word(CHECKS_PASSED, c)),
          failed: list<unknown>(ai.failed).map((c) => word(CHECKS_FAILED, c)),
        }
      : null,
  };
}

const AGENT: Record<string, string> = {
  working: "Jane is working on it",
  waiting_reply: "Jane is waiting for a reply",
  confirming: "Jane is watching for it",
  switching: "Jane is watching for the switch",
  handed_off: "with the team",
  finished: "Jane is finished",
};

// A practice case has no team: the owner has what Jane can't do, and a bill case waits for next
// month's bill, not a switch.
const PRACTICE_AGENT: Record<string, string> = {
  ...AGENT,
  confirming: "Jane is waiting for the owner's yes or no",
  switching: "Jane is waiting for next month's bill",
  handed_off: "with the owner",
};

export function stateWords({ status, agent }: CaseState, { practice = false } = {}): string {
  const label = word(TEAM_STATUS_LABELS, status);
  return agent ? `${label}, ${word(practice ? PRACTICE_AGENT : AGENT, agent)}` : label;
}

export function effectWords(effect: Effect): string {
  switch (effect.kind) {
    case "send":
      return {
        request: "An email or call to the company",
        follow_up: "A follow-up email",
        answer: "An answer to the company",
      }[effect.message];
    case "wake":
      return "A time to come back to it";
    case "tell_person":
      return "The person is told";
  }
}

// The branch of the rule table (./transition.ts). Every one has its words, or this doesn't compile.
export const REASONS: Record<Reason, string> = {
  refused_closed: "This can't happen to a closed case",
  refused_agent: "This can't happen from where Jane stands",
  refused_status: "This can't happen in this status",
  nothing_changes: "A note on the case: nothing changes",
  agent_takes_it: "An approved request goes to Jane",
  agent_gives_it_back: "Its first step couldn't be queued, so it's given back",
  agent_takes_it_back: "What was missing was added, so Jane takes it back",
  write_to_company: "Jane is to write to the company",
  wait_for_reply: "Something was sent, so the case waits for a reply",
  follow_ups_left: "No reply yet and follow-ups are left, so another goes",
  follow_ups_spent: "No reply and no follow-ups left, so the team gets it",
  team_takes_it: "Jane can't go on, so the team gets it",
  person_cancels: "Only the person can cancel, so it waits on them",
  watch_for_charge: "They say they cancelled, so Jane watches for a charge",
  no_further_charge: "No charge came, so it's done",
  charged_again: "A charge came anyway, so the team gets it",
  person_still_to_cancel: "Still being charged, so it waits on the person",
  person_switches: "Only the person can sign up, so it waits on them",
  partner_bound_it: "The new policy is bound, so Jane waits for its first payment",
  switch_showed: "The switch showed, so it's done",
  reply_being_read: "A reply came while Jane waited, so it gets read",
  company_did_it: "The company did it, so it's done",
  jane_answers: "They asked something Jane knows, so Jane answers",
  secret_asked: "They asked for a secret, so the person and the team get it",
  person_asked: "They asked something only the person knows",
  company_wants_person: "They want the person, so it waits on them",
  company_said_no: "They said no, so the team gets it",
  reply_unclear: "What they meant isn't clear, so the team reads it",
  wait_again: "The reading failed, so it waits to try again",
  send_persons_answer: "The person answered, so it gets sent",
  back_with_person: "Their answer didn't send, so it's back with them",
  price_lowered: "The price came down, so it's done",
  offer_for_person: "An offer was made that only the person can take",
  nobody_answered: "Nobody picked up, so the team gets it",
  price_needs_check: "The new price needs a person's check, so the team gets it",
  offer_accepted: "They accepted, so the team puts it in place",
  offer_declined: "They turned it down, so the case closes",
  money_came_back: "The money came back, so it's done",
  money_after_done: "Money came back after the case was done",
  saving_looked_at: "The saving was checked; the case stays done",
  team_set_status: "The team set the status",
  finished: "It was finished",
  offer_taken: "The offer is within what Jane may accept, so the acceptance goes out",
  offer_pushed_back: "Jane asks for more before it takes anything",
  ladder_call: "The vendor said no by email, so Jane tries a call",
  owner_has_it: "Jane can't get more, so the owner decides",
  owner_accepts: "The owner said yes, so the acceptance goes out",
  waiting_for_next_bill: "The acceptance went, so Jane waits for the bill that should show it",
  price_not_applied: "The next bill doesn't show the price, so it goes back to the owner",
};

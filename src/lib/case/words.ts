import { TEAM_STATUS_LABELS } from "@/lib/action-status";
import { formatCents } from "@/lib/money";
import type {
  CallRead,
  CaseEvent,
  CaseEventOf,
  HandOffWhy,
  OfferNext,
  ReplyKept,
  SavingState,
  SendKind,
} from "./events";

// A case's event in plain words, for the team's timeline. Pure. Every event, reason and outcome
// has its words, or this doesn't compile.

export const HANDED: Record<HandOffWhy, string> = {
  real_account: "the account has real data now",
  email_off: "the agent's email isn't set up",
  no_company: "there's no one company to write to",
  dispute: "the person chose to dispute it with their card",
  no_support_email: "no support email for the company",
  not_email: "this kind of request needs a call",
  message_check: "the message didn't pass the checks",
  no_reply: "no reply after the follow-ups",
  calls_off: "calls aren't set up",
  rule_cannot_call: "a rule can't start a call",
  call_facts_missing: "no phone number or price for a call",
  no_call_script: "no call script for this request",
  script_check: "the call script didn't pass the checks",
  send_failed: "the email didn't send after every try",
  send_unknown: "an email may have gone out and the mail provider can't say",
  cannot_answer: "the detail the company asked for is gone",
  unread_reply: "the reply couldn't be read",
  switch_new_service: "the new service started; the old one is to be cancelled",
  switch_not_seen: "the switch never showed in the account",
  policy_gone: "the policy or quote is gone",
  no_partner: "no insurance partner can bind it",
  payment_late: "no first payment was confirmed",
  payment_failed: "the first payment failed",
};

const SENDS: Record<SendKind, string> = {
  request: "the request",
  follow_up: "a follow-up",
  answer: "an answer",
};

export const KEPT: Record<ReplyKept, string> = {
  unverified: "the sender couldn't be verified",
  other_sender: "not from the company written to",
  not_waiting: "the case wasn't waiting for it",
  taken: "another reply was being read",
};

const CALL: Record<CallRead, string> = {
  lowered: "the price was lowered",
  offer: "an offer for the person to decide",
  needs_person: "they will only talk to the account holder",
  refused: "no offers",
  no_answer: "nobody picked up",
  price_check: "a price too low to count without a check",
  unclear: "needs a person to read it",
};

const SAVING: Record<SavingState, string> = {
  verified: "seen in the transactions",
  held: "still holding",
  not_seen: "not showing in the transactions",
  done: "no longer showing",
};

const NEXT: Record<OfferNext, string> = {
  accept: "Jane accepts it",
  ask_owner: "it goes to the owner for a yes or no",
  push_back: "Jane pushes back",
  call: "Jane moves to a call",
  hand_off: "Jane hands it to the owner",
};

const TIER: Record<string, string> = {
  A: "the same service at a lower price",
  B: "a lower price that needs a new contract",
  C: "less or different service, or no lower price",
  D: "leaving or cancelling",
};

// What a practice vendor said and what Jane does about it; a refusal is not an offer.
function offerReadWords(event: CaseEventOf<"offer_read">): string {
  const by = event.channel === "voice" ? "On the call" : "By email";
  if (event.kind === "refusal")
    return `${by}, the vendor said no and offered nothing; ${NEXT[event.next]}`;
  if (event.kind === "unclear")
    return `${by}, the vendor's reply couldn't be placed; ${NEXT[event.next]}`;
  const price =
    event.monthlyCents === undefined
      ? ""
      : `${formatCents(event.monthlyCents)} a month${event.months ? ` for ${event.months} months` : ""}, `;
  return `${by}, the vendor offered ${price}${event.tier ? TIER[event.tier] : "something"}; ${NEXT[event.next]}`;
}

export function eventWords(event: CaseEvent): string {
  switch (event.type) {
    case "started":
      return event.holdUntil
        ? "The agent took it on, held back so the yes can be taken back"
        : "The agent took it on";
    case "start_failed":
      return "The agent's first step couldn't be queued; given back";
    case "request_due":
      return "Decided to write to the company";
    case "request_sent":
      return event.channel === "voice" ? "Called the company" : "Sent the request";
    case "follow_up_due":
      return `Time to follow up (${event.sentSoFar} sent so far)`;
    case "follow_up_sent":
      return "Sent a follow-up";
    case "late_send":
      return "An email left after the case had moved on";
    case "send_started":
      return `About to send ${SENDS[event.send]}`;
    case "send_failed":
      return "The email didn't send; it will be tried again";
    case "handed_off":
      return `Passed to the team: ${HANDED[event.why]}`;
    case "self_cancel_asked":
      return `Asked the person to cancel on the company's page; watching until ${event.confirmAfter}`;
    case "self_cancel_reported":
      return "The person said they cancelled";
    case "cancel_confirmed":
      return "No further charge: the cancellation is confirmed";
    case "cancel_charged":
      return `Charged again on ${event.chargedOn} after cancelling; passed to the team`;
    case "cancel_reminded":
      return `Still charged on ${event.chargedOn}; reminded the person, watching until ${event.confirmAfter}`;
    case "switch_asked":
      return "Asked the person to switch; watching the account";
    case "switch_bound":
      return "The insurance partner bound the new policy";
    case "switch_confirmed":
      return "The switch showed in the account";
    case "reply_kept":
      return `A message kept unread: ${KEPT[event.why]}`;
    case "reply_taken":
      return event.channel === "voice" ? "A call result came in" : "A reply came in";
    case "reply_read":
      switch (event.outcome) {
        case "done":
          return "Read: the company did it";
        case "needs_info":
          return event.next === "answer"
            ? "Read: they asked for a detail Jane can answer"
            : event.next === "never_share"
              ? "Read: they asked for something Jane never shares"
              : "Read: they asked a question for the person";
        case "needs_person":
          return "Read: they want to hear from the person";
        case "refused":
          return "Read: they said no; passed to the team";
        case "unclear":
          return "Read: unclear; passed to the team";
        default:
          return unreachable(event.outcome);
      }
    case "reply_released":
      return "The reply couldn't be read; waiting to try again";
    case "answer_given":
      return "The person answered";
    case "answer_released":
      return "The answer didn't send; back with the person";
    case "answer_sent":
      return event.by === "owner" ? "Sent the person's answer" : "Sent Jane's answer";
    case "call_read":
      return `Call result: ${CALL[event.result]}`;
    case "offer_answered":
      return event.accepted ? "The person accepted the offer" : "The person declined the offer";
    case "offer_read":
      return offerReadWords(event);
    case "offer_decided":
      return event.accepted ? "The owner said yes to the offer" : "The owner said no to the offer";
    case "acceptance_sent":
      return `Sent the acceptance; waiting for the bill due ${longDay(event.billOn)}`;
    case "bill_checked":
      return event.result === "proven"
        ? `The next bill shows it: ${formatCents(event.newCents)} a month${forMonths(event.months)}, was ${formatCents(event.oldCents)}`
        : `The next bill doesn't show it: ${formatCents(event.newCents)} a month, ${formatCents(event.agreedCents)}${forMonths(event.months)} was agreed`;
    case "resumed":
      return "A support email was added; the agent took it back";
    case "refund_seen":
      return `Saw ${formatCents(event.cents)} come back on ${event.seenOn}${event.closed ? "; closed" : ""}`;
    case "saving_checked":
      return `Saving checked: ${SAVING[event.to]}`;
    case "team_changed":
      return `The team set it to "${TEAM_STATUS_LABELS[event.to]}"`;
    case "finished":
      return "Finished";
    default:
      return unreachable(event);
  }
}

const forMonths = (months: number | undefined) => (months ? ` for ${months} months` : "");

// "2027-01-13" as "January 13, 2027".
function longDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? day
    : d.toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "long",
        day: "numeric",
        year: "numeric",
      });
}

function unreachable(value: never): never {
  throw new Error(`No words for: ${JSON.stringify(value)}`);
}

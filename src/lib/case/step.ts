import { SWITCH_WATCH_DAYS } from "@/config/agent";
import type { CaseStepStatus } from "@/generated/prisma/client";
import type { CaseChannel, CaseEvent, CaseState } from "./events";

// A case's attempts (case_steps), as its events move them: what an event does to the attempt it
// happens in. Pure. Today an action has one attempt, the email thread (or the phone call, or the
// step that is the person's own to take); nothing plans a second one.

export type StepChange = {
  // The channel of an attempt this event can begin: it opens one if none is under way.
  begins?: CaseChannel;
  status?: CaseStepStatus;
  // How it came out, or why it stopped: a short code.
  result?: string;
  deadlineAt?: Date | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
export const OPEN_STEP: readonly CaseStepStatus[] = ["planned", "running", "waiting"];

const waiting: StepChange = { status: "waiting" };
const running: StepChange = { status: "running" };
const done = (result: string): StepChange => ({ status: "done", result, deadlineAt: null });
const failed = (result: string): StepChange => ({ status: "failed", result, deadlineAt: null });

// What `event` does to the attempt, given how the case stands after it. Null: nothing (it isn't
// about an attempt, or it only happened during one).
export function stepChange(event: CaseEvent, after: CaseState): StepChange | null {
  switch (event.type) {
    case "request_due":
      return { begins: event.channel ?? "email", ...running };
    case "request_sent":
      return { begins: event.channel ?? "email", ...waiting };
    case "send_failed":
      return event.send === "request" ? { status: "planned" } : waiting;
    case "follow_up_due":
      return after.agent === "handed_off" ? failed("no_reply") : waiting;
    case "follow_up_sent":
    case "reply_released":
    case "answer_sent":
    case "answer_given":
    case "answer_released":
      return waiting;
    case "reply_taken":
      return running;
    case "reply_read":
      if (event.outcome === "done") return done("done");
      if (event.outcome === "needs_info") {
        if (event.next === "answer") return running;
        return event.next === "never_share" ? failed("never_share") : waiting;
      }
      return failed(event.outcome);
    case "call_read":
      if (event.result === "lowered") return done("lowered");
      return event.result === "offer" ? waiting : failed(event.result);
    case "offer_answered":
      return event.accepted ? done("offer_accepted") : failed("offer_declined");
    // A practice negotiation: Jane at work, waiting on the owner, or at the wall.
    case "offer_read":
      if (event.next === "ask_owner") return waiting;
      return event.next === "hand_off" ? failed("hand_off") : running;
    case "offer_decided":
      return event.accepted ? running : failed("offer_declined");
    case "acceptance_sent":
      return waiting;
    case "bill_checked":
      return event.result === "proven" ? done("proven") : failed("not_applied");
    case "self_cancel_asked":
      return { begins: "owner", ...waiting, deadlineAt: new Date(event.confirmAfter) };
    case "self_cancel_reported":
      return waiting;
    case "cancel_reminded":
      return { ...waiting, deadlineAt: new Date(event.confirmAfter) };
    case "cancel_confirmed":
      return done("confirmed");
    case "cancel_charged":
      return failed("charged_again");
    case "switch_asked":
      return {
        begins: "owner",
        ...waiting,
        deadlineAt: new Date(event.at.getTime() + SWITCH_WATCH_DAYS * DAY_MS),
      };
    case "switch_confirmed":
      return done("switched");
    case "handed_off":
      // The person's new service is on: their part of it worked.
      return event.why === "switch_new_service" ? done(event.why) : failed(event.why);
    case "refund_seen":
      return event.closed ? done("refund_seen") : null;
    case "finished":
      return done("done");
    case "team_changed":
      return after.agent === "handed_off" || after.status === "done" || after.status === "failed"
        ? { status: "skipped", result: "team", deadlineAt: null }
        : null;
    case "started":
    case "start_failed":
    case "late_send":
    // Only before an email goes: the attempt already says what it is doing.
    case "send_started":
    case "reply_kept":
    case "resumed":
    case "saving_checked":
    // An insurance partner binds it; none of the channels.
    case "switch_bound":
      return null;
    default:
      return unreachable(event);
  }
}

// Whether an event is one that only happens while an attempt is under way: for an action already
// under way when attempts began to be kept, the first such event records its attempt.
export function underWay(event: CaseEvent): CaseChannel | null {
  const during = [
    "follow_up_due",
    "follow_up_sent",
    "reply_taken",
    "reply_read",
    "answer_given",
    "answer_sent",
    "call_read",
    "offer_answered",
    "offer_read",
    "offer_decided",
    "acceptance_sent",
    "self_cancel_reported",
    "cancel_reminded",
    "cancel_confirmed",
    "cancel_charged",
  ];
  if (!during.includes(event.type)) return null;
  return event.channel ?? (event.type.startsWith("cancel_") ? "owner" : "email");
}

function unreachable(value: never): never {
  throw new Error(`Unhandled case event: ${JSON.stringify(value)}`);
}

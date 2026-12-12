import type { ActionStatus, AgentState } from "@/generated/prisma/client";

// What can happen on a case (an Action), as the log keeps it (case_events). Pure: types and the
// shape a row takes.
//
// An event is a fact: the time it happened comes on it, and the rest is ids, short codes, figures
// and days. A message is pointed at by its agent_messages id. Never a secret, a token, a phone,
// account or card number, or words a company or the person wrote.

export type CaseChannel = "email" | "voice" | "post" | "owner";

// Why the agent passed a case to the team (the sentence itself stays on the action).
export type HandOffWhy =
  | "real_account"
  | "email_off"
  | "no_company"
  | "dispute"
  | "no_support_email"
  | "not_email"
  | "message_check"
  | "no_reply"
  | "calls_off"
  | "rule_cannot_call"
  | "call_facts_missing"
  | "no_call_script"
  | "script_check"
  | "send_failed"
  | "send_unknown"
  | "cannot_answer"
  | "unread_reply"
  | "switch_new_service"
  | "switch_not_seen"
  | "policy_gone"
  | "no_partner"
  | "payment_late"
  | "payment_failed";

export type SendKind = "request" | "follow_up" | "answer";
// The mail provider an email was handed to.
export type SendVia = "resend" | "agentmail";
export type ReplyOutcome = "done" | "needs_info" | "needs_person" | "refused" | "unclear";
// What Jane does about a company's question: answers it itself, asks the person, or neither,
// because it asked for something Jane never shares.
export type QuestionNext = "answer" | "ask" | "never_share";
export type CallRead =
  | "lowered"
  | "offer"
  | "needs_person"
  | "refused"
  | "no_answer"
  // The call says lowered, by more than is believable: a person checks it.
  | "price_check"
  | "unclear";
export type ReplyKept = "unverified" | "other_sender" | "not_waiting" | "taken";
export type SavingState = "verified" | "held" | "not_seen" | "done";

// A practice negotiation (src/lib/practice/): what the vendor's reply was, and what Jane did about it.
// "unclear" is a reply the rules could not place.
export type OfferReadKind = "offer" | "refusal" | "unclear";
export type OfferNext = "accept" | "ask_owner" | "push_back" | "call" | "hand_off";
export type OfferAngle = "evidence" | "no_contract" | "lower" | "service";
export type BillResult = "proven" | "not_applied";

type Happened =
  // The agent's hand-over: taken on, or given back because its first step couldn't be queued
  // (no longer written, since the job now lands with "started"; older logs have it).
  | { type: "started"; holdUntil?: string }
  | { type: "start_failed" }
  // Sending: decided on, delivered, or given back because it didn't go.
  | { type: "request_due" }
  | { type: "request_sent"; messageId: string }
  | { type: "follow_up_due"; sentSoFar: number }
  | { type: "follow_up_sent"; messageId: string }
  // An email that left after the case had moved on from waiting for it.
  | { type: "late_send"; messageId: string }
  | { type: "send_failed"; send: SendKind }
  // Written before the email is handed to the provider, so a case whose process was lost
  // in between can tell that an email may have gone (src/lib/agent/send-mark.ts).
  | { type: "send_started"; send: SendKind; via: SendVia }
  | { type: "handed_off"; why: HandOffWhy }
  // A company that only cancels from the person's own account.
  | { type: "self_cancel_asked"; confirmAfter: string }
  | { type: "self_cancel_reported" }
  | { type: "cancel_confirmed"; by: "missed_charge" | "missed_charge_untold" }
  | { type: "cancel_charged"; chargedOn: string }
  | { type: "cancel_reminded"; chargedOn: string; confirmAfter: string }
  // Switching to the option the person picked.
  | { type: "switch_asked" }
  | { type: "switch_bound" }
  | { type: "switch_confirmed"; annualCents?: number }
  // A company's reply: kept unread, or taken and read (or given back to be read again).
  | { type: "reply_kept"; messageId: string; why: ReplyKept }
  | { type: "reply_taken"; messageId?: string }
  | { type: "reply_read"; outcome: ReplyOutcome; next?: QuestionNext; messageId?: string }
  | { type: "reply_released" }
  // The company's question: the person's answer, and any answer going out.
  | { type: "answer_given" }
  | { type: "answer_released" }
  | { type: "answer_sent"; messageId: string; by: "jane" | "owner" }
  // Phone calls.
  | { type: "call_read"; result: CallRead; messageId?: string }
  | { type: "offer_answered"; accepted: boolean }
  // The team added what was missing, and the agent takes it back.
  | { type: "resumed" }
  // Money seen in the person's own transactions.
  | { type: "refund_seen"; cents: number; seenOn: string; closed: boolean }
  | { type: "saving_checked"; to: SavingState; cents: number }
  // A practice vendor's reply read as an offer, a refusal or neither, and what Jane does about it.
  // The figures are the offer's (whole cents, months, 0 for none); a refusal has none.
  | {
      type: "offer_read";
      kind: OfferReadKind;
      next: OfferNext;
      round: number;
      messageId?: string;
      // A, B, C or D; none for a refusal or a reply that wasn't placed.
      tier?: string;
      angle?: OfferAngle;
      monthlyCents?: number;
      months?: number;
      contractMonths?: number;
      // The vendor spoke of a contract the reader couldn't measure.
      contractUnknown?: boolean;
      serviceChange?: string;
      creditCents?: number;
      feesRemovedCents?: number;
      paperFeeRemoved?: boolean;
    }
  // The owner's yes or no to an offer that was theirs to take.
  | { type: "offer_decided"; accepted: boolean }
  // The acceptance has left; the case now waits for the bill that should show the price.
  | { type: "acceptance_sent"; messageId: string; billOn: string }
  // The next bill, set against what was agreed.
  | {
      type: "bill_checked";
      result: BillResult;
      oldCents: number;
      newCents: number;
      agreedCents: number;
      // The months the agreed price holds, when it ends.
      months?: number;
      why?: string;
    }
  // The team changed the status on the queue.
  | { type: "team_changed"; to: ActionStatus }
  // Finished with nothing to hear back (a sample person's past wins).
  | { type: "finished" };

export type CaseEventType = Happened["type"];
export type CaseEvent = Happened & { at: Date; channel?: CaseChannel };
export type CaseEventOf<T extends CaseEventType> = Extract<CaseEvent, { type: T }>;
// An event before its time is put on it: the writer stamps the moment of the write.
export type Unstamped<T extends CaseEventType = CaseEventType> = T extends CaseEventType
  ? Omit<CaseEventOf<T>, "at">
  : never;

export type CaseState = { status: ActionStatus; agent: AgentState | null };

// How a case starts: approved, queued, not yet the agent's.
export const NEW_CASE: CaseState = { status: "queued", agent: null };

// A code, an id or a day. Nothing with a space in it, so no sentence; nothing that is only digits
// and separators and long enough to be a phone, account or card number.
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const LONG_NUMBER = /^[\d.:-]{7,}$/;
const DAY_OR_TIME = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/;

export function assertPayload(payload: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(payload)) {
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "number" && Number.isSafeInteger(value)) continue;
    if (
      typeof value === "string" &&
      (DAY_OR_TIME.test(value) || (CODE.test(value) && !LONG_NUMBER.test(value)))
    ) {
      continue;
    }
    // The key only: the value is what must not be repeated anywhere.
    throw new Error(`A case event's payload holds ids, codes and figures only (${key})`);
  }
}

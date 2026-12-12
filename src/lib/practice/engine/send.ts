import { AGENT_FOLLOW_UP_DAYS } from "@/config/agent";
import { NEXT_BILL_AFTER_DAYS } from "@/config/negotiation";
import type { PrismaClient } from "@/generated/prisma/client";
import { goAhead, messageStopped, messagePassed } from "@/lib/case/choices";
import type { CaseChannel, Unstamped } from "@/lib/case/events";
import { DAY_MS, isoDay } from "@/lib/dates";
import { checkGuardrails } from "@/lib/guardrails";
import {
  handOff,
  merchantOf,
  setStatus,
  type LoadedAction,
  type NewMessage,
  type Options,
} from "@/lib/agent/action";
import { agentFromAddress } from "@/lib/agent/mail";
import { simulatedAddress } from "@/lib/agent/simulated-company";
import type { CaseJob } from "@/lib/case/outbox";
import { addDays } from "../bill-math";
import {
  acceptMessage,
  accountMessage,
  allowedFigures,
  callLines,
  hasEvidence,
  identityMessage,
  pushBackMessage,
  requestMessage,
  unsupportedFigures,
  type Written,
} from "../jane/messages";
import type { Angle } from "../jane/decide";
import { historyOf, practiceFactsOf } from "./facts";
import { replyHours } from "../world/desk";

// One email (or call) of a practice case. It never reaches a provider: the practice vendor's desk
// answers from a job, and nothing here imports the mail door. What Jane says is a template filled
// with figures from the bill or the vendor's own offer, checked before it goes.

type StepResult = "sent" | "followed_up" | "handed_off" | "waiting" | "skipped";

const sentKey = (key: string) => `sent:${key}`;
const ANGLES: readonly string[] = ["evidence", "no_contract", "lower", "service"];

export async function practiceSend(
  userId: string,
  action: LoadedAction,
  key: string,
  practice: string | undefined,
  {
    client,
    now,
    notify,
  }: { client: PrismaClient; now: Date; notify: NonNullable<Options["notify"]> },
): Promise<StepResult> {
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id);
  if (!facts) throw new Error("This isn't a practice case");
  const options = { client, now, notify };
  const { lastOffer } = await historyOf(userId, action.id, client);
  const jane = facts.jane;

  const kind = practice ?? "request";
  let written: Written;
  let lines: string[] | null = null;
  if (kind === "request") written = requestMessage(jane);
  else if (kind === "account") written = accountMessage(jane);
  else if (kind === "identity") written = identityMessage(jane);
  else if (kind === "accept") {
    if (!lastOffer) throw new Error("There is no offer to accept");
    written = acceptMessage(jane, lastOffer);
  } else if (kind === "call") {
    lines = callLines(jane, hasEvidence(jane));
    written = { subject: `Call: ${jane.vendorName}`, body: lines.join("\n") };
  } else if (kind.startsWith("push_back:") && ANGLES.includes(kind.slice(10))) {
    written = pushBackMessage(kind.slice(10) as Angle, jane, lastOffer);
  } else {
    throw new Error(`Unknown practice send: ${kind}`);
  }

  // The existing guardrail with its allowed figures, and the practice's own: only the bill's and the
  // vendor's figures, never a limit.
  const allowed = allowedFigures(jane, lastOffer ? [lastOffer] : []);
  const text = `${written.subject}\n${written.body}`;
  const checked = checkGuardrails(text, [...allowed]);
  if (!checked.ok || unsupportedFigures(text, allowed).length > 0) {
    await handOff(
      userId,
      action,
      "The message didn't pass Jane's checks; it needs a person.",
      "message_check",
      options,
      {
        decision: messageStopped("message_check", {
          facts: { draftedBy: "template", failedChecks: checked.ok ? [] : checked.issues },
        }),
      },
    );
    return "handed_off";
  }

  const to = simulatedAddress(merchantOf(action));
  const message: NewMessage = {
    direction: "outbound",
    from: agentFromAddress(),
    to,
    subject: written.subject,
    body: written.body,
  };
  const channel: CaseChannel = kind === "call" ? "voice" : "email";
  const next = new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);
  const deskReply: CaseJob = {
    kind: "agent_simulated_reply",
    payload: { userId, actionId: action.id },
    // A call is answered at once; an email some hours later, the same hours each time.
    runAt:
      channel === "voice"
        ? now
        : new Date(now.getTime() + replyHours(action.id, action.agentMessages.length) * 3_600_000),
  };

  if (kind === "accept") {
    const billOn = addDays(isoDay(now), NEXT_BILL_AFTER_DAYS);
    const wakeAt = new Date(`${billOn}T12:00:00.000Z`);
    await setStatus(
      userId,
      action,
      (messageId: string) =>
        ({ type: "acceptance_sent", channel, messageId, billOn }) as const satisfies Unstamped,
      { agentNextAt: wakeAt, userTodo: null },
      options,
      {
        message,
        left: true,
        dedupeKey: sentKey(key),
        jobs: [
          {
            kind: "agent_step",
            payload: {
              userId,
              actionId: action.id,
              wakeAt: wakeAt.toISOString(),
              revision: action.revision,
            },
            runAt: wakeAt,
          },
        ],
      },
    );
    return "sent";
  }

  const written_ = { message, left: true, dedupeKey: sentKey(key), jobs: [deskReply] };
  const data = { agentNextAt: next, userTodo: null };
  if (kind === "request") {
    await setStatus(
      userId,
      action,
      (messageId: string) =>
        ({ type: "request_sent", channel: "email", messageId }) as const satisfies Unstamped,
      data,
      options,
      {
        ...written_,
        decision: messagePassed({ facts: { draftedBy: "template", channel: "email" } }),
      },
    );
  } else if (kind === "call") {
    await setStatus(
      userId,
      action,
      (messageId: string) =>
        ({ type: "request_sent", channel: "voice", messageId }) as const satisfies Unstamped,
      data,
      options,
      { ...written_, decision: goAhead("call") },
    );
  } else {
    // An answer or a push-back: a fact, the choice to send it was made when the reply was read.
    await setStatus(
      userId,
      action,
      (messageId: string) =>
        ({
          type: "answer_sent",
          channel: "email",
          messageId,
          by: "jane",
        }) as const satisfies Unstamped,
      data,
      options,
      written_,
    );
  }
  return "sent";
}

import { AGENT_CALL_LOWEST_SHARE, AGENT_CALL_TYPES } from "@/config/agent";
import { isTrialUser } from "@/lib/trial-ids";
import type { PrismaClient } from "@/generated/prisma/client";
import { sendStatusEmail } from "@/lib/action-emails";
import {
  AnswerError,
  fill,
  handOff,
  loadAction,
  merchantOf,
  messageRow,
  note,
  record,
  setStatus,
  type LoadedAction,
} from "@/lib/agent/action";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import { onSampleDataOnly } from "@/lib/concierge-mode";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import type { CallRead } from "@/lib/case/events";
import { appendCaseEvent, changeCase, withCase } from "@/lib/case/log";
import { PLACEHOLDERS, draftMessage, draftPayload } from "@/lib/drafts";
import { checkGuardrails } from "@/lib/guardrails";
import { enqueueJob } from "@/lib/jobs";
import { companyFacts } from "@/lib/merchants";
import { formatCents } from "@/lib/money";
import {
  CALL_OUTCOMES,
  SIMULATED_NUMBER,
  callMode,
  simulatedCall,
  type CallResult,
} from "./provider";
import { meteredClaude } from "@/lib/claude-budget";
import { systemDb } from "@/lib/system-db";

// The agent's phone calls (spec step 54): bill negotiation. A call only ever happens with
// the person's own yes on that bill. The script comes from the playbook and the draft; the
// call's transcript and outcome go on the action's timeline. Anything with a contract,
// a fee or a new plan is never accepted on the call: the person decides.

type Options = { client?: PrismaClient; now?: Date; notify?: typeof sendStatusEmail };

export const isCallAction = (type: string) =>
  (AGENT_CALL_TYPES as readonly string[]).includes(type);

type BillFacts = { monthlyCents: number | null; typicalHighCents: number | null };

const billFacts = (action: LoadedAction): BillFacts => {
  const e = (action.decision.finding.evidence ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  return { monthlyCents: num(e.monthlyCents), typicalHighCents: num(e.typicalHighCents) };
};

// The price to aim for: the person's own number from the plan, or the top of the typical
// range we showed them.
function targetCents(action: LoadedAction): number | null {
  const chosen = (action.decision.options ?? {}) as { targetMonthly?: unknown };
  if (typeof chosen.targetMonthly === "number") return chosen.targetMonthly;
  return billFacts(action).typicalHighCents;
}

// Starts the call for an approved bill. Returns what happened.
export async function startCall(
  userId: string,
  action: LoadedAction,
  { client = defaultClient, now = new Date(), notify = sendStatusEmail }: Options = {},
): Promise<"called" | "handed_off"> {
  const options = { client, now, notify };
  // Belt and braces: only the person's own yes on this bill starts a call.
  if (action.decision.source === "rule" || action.decision.source === "auto") {
    await handOff(
      userId,
      action,
      "Calls need the person's own yes; a rule can't start one.",
      "rule_cannot_call",
      options,
    );
    return "handed_off";
  }
  // Sample data never reaches a real company: the simulated number answers, as for a trial person.
  const mode = (await onSampleDataOnly(userId, { client })) ? "simulated" : callMode(userId);
  if (mode === "off") {
    await handOff(
      userId,
      action,
      "Calls aren't set up yet: the team calls instead.",
      "calls_off",
      options,
    );
    return "handed_off";
  }
  const company = merchantOf(action);
  const { merchant: row } = await companyFacts(company, { client });
  const phone = mode === "simulated" ? SIMULATED_NUMBER : row?.supportPhone;
  const target = targetCents(action);
  const { monthlyCents } = billFacts(action);
  if (!phone || target === null || monthlyCents === null) {
    await handOff(
      userId,
      action,
      !phone
        ? `No support phone for ${company} in the merchant directory.`
        : "The bill's price or the price to aim for is missing.",
      "call_facts_missing",
      options,
    );
    return "handed_off";
  }

  const finding = action.decision.finding;
  const draft = await draftMessage(action.type, finding, {
    useClaude: !isTrialUser(userId),
    client: meteredClaude(userId),
  });
  const prepared = draftPayload(action.type, finding);
  if (!draft || !prepared) {
    await handOff(userId, action, "No call script for this request.", "no_call_script", options);
    return "handed_off";
  }
  const script = [
    "This call may be recorded.",
    fill(draft.draft.body, action).replaceAll(PLACEHOLDERS.name, "the account holder"),
    `The typical price for this kind of service is up to ${formatCents(target)} a month; they pay ${formatCents(monthlyCents)}.`,
    action.user.acceptSimpleOffers
      ? "You may accept a lower monthly price, even on a different plan of the same service, if there's no contract and no fee. Anything with a contract or a fee: write it down and say the account holder will decide."
      : "Don't accept a contract, a fee or a different plan: write the offer down and say the account holder will decide.",
  ].join("\n\n");
  const allowed = [...prepared.allowedCents, target, monthlyCents];
  if (!checkGuardrails(script, allowed, "bill_negotiation").ok) {
    await handOff(
      userId,
      action,
      "The call script didn't pass Jane's checks; it needs a person.",
      "script_check",
      options,
    );
    return "handed_off";
  }

  const messageId = await record(
    userId,
    action.id,
    {
      direction: "outbound",
      to: `tel:${phone}`,
      from: "Jane",
      subject: "Phone call",
      body: script,
    },
    null,
    client,
  );
  // The simulated provider answers through a job. Real companies are never called here.
  await enqueueJob("voice_simulated_result", { userId, actionId: action.id }, { client, now });
  await setStatus(
    userId,
    action,
    "in_progress",
    { agentState: "waiting_reply", agentNextAt: null, userTodo: null },
    options,
    { type: "request_sent", channel: "voice", messageId },
  );
  await logAudit(
    SYSTEM_ACTOR,
    "agent_call_started",
    { type: "action", id: action.id },
    {
      user_id: userId,
    },
  );
  await track(userId, "agent_call_started", { action_type: action.type });
  return "called";
}

// A call's result, by the action's token. Kept on the timeline; acted on only while the
// agent is waiting for it.
export async function handleCallResult(
  token: string,
  result: CallResult,
  { client = defaultClient, now = new Date(), notify = sendStatusEmail }: Options = {},
): Promise<"acted" | "kept" | "unknown"> {
  if (!CALL_OUTCOMES.includes(result.outcome)) return "unknown";
  // A system lookup by the token; everything after it is scoped to that person.
  const found = await systemDb(
    "The agent's cron and reply links: finds actions across people, nobody is signed in",
    client,
  ).action.findUnique({
    where: { replyToken: token },
    select: { id: true, userId: true },
  });
  if (!found) return "unknown";
  const { userId } = found;
  const action = await loadAction(userId, found.id, client);
  if (!action || !isCallAction(action.type)) return "unknown";
  const company = merchantOf(action);
  const { monthlyCents } = billFacts(action);
  const summary = {
    lowered: `${company} lowered the bill to ${result.newMonthlyCents === null ? "a lower price" : formatCents(result.newMonthlyCents)} a month.`,
    offer: `${company} offered ${result.offer ?? "a new plan"}; the account holder decides.`,
    refused: `${company} had no offers.`,
    needs_person: `${company} will only talk to the account holder.`,
    no_answer: `Nobody at ${company} picked up.`,
  }[result.outcome];
  const heard = messageRow(
    userId,
    action.id,
    {
      direction: "inbound",
      to: "Jane",
      from: `tel:${company}`,
      subject: "Call result",
      body: result.transcript,
    },
    {
      outcome:
        result.outcome === "lowered"
          ? "done"
          : result.outcome === "offer"
            ? "needs_info"
            : result.outcome === "needs_person"
              ? "needs_person"
              : "refused",
      summary,
      question: null,
      source: "rules",
    },
  );
  // The result is kept either way, and taken only by the first while the agent waits for it: two at
  // once both saw the call waiting, and each sent its own "done" email.
  const taken = await withCase(
    userId,
    action.id,
    async (tx, held) => {
      const { id: messageId } = await tx.agentMessage.create({ data: heard, select: { id: true } });
      if (!held) return null;
      const { count } = await tx.action.updateMany({
        where: { id: action.id, userId, agentState: "waiting_reply", status: "in_progress" },
        data: { agentState: "working" },
      });
      await appendCaseEvent(
        tx,
        held,
        count > 0
          ? { type: "reply_taken", at: now, channel: "voice", messageId }
          : {
              type: "reply_kept",
              at: now,
              channel: "voice",
              messageId,
              why: "not_waiting",
            },
      );
      return count > 0 ? messageId : null;
    },
    client,
  );
  if (taken === null) return "kept";
  const readAs = (read: CallRead) =>
    ({ type: "call_read", channel: "voice", messageId: taken, result: read }) as const;
  try {
    const options = { client, now, notify };
    // An offer inside the person's limit (spec step 62) counts as accepted on the call.
    const terms = result.offerTerms;
    const withinLimit =
      result.outcome === "offer" &&
      action.user.acceptSimpleOffers &&
      terms !== undefined &&
      terms !== null &&
      terms.contractMonths === 0 &&
      terms.feeCents === 0 &&
      monthlyCents !== null &&
      terms.monthlyCents < monthlyCents;
    const lowerTo = withinLimit ? terms!.monthlyCents : result.newMonthlyCents;
    // The new price comes from the call provider, not from a bill: one far below what it was is a
    // person's to check before a whole bill counts as saved.
    const plausible =
      lowerTo !== null &&
      monthlyCents !== null &&
      lowerTo >= monthlyCents * AGENT_CALL_LOWEST_SHARE;
    if (
      (result.outcome === "lowered" || withinLimit) &&
      lowerTo !== null &&
      monthlyCents !== null &&
      lowerTo < monthlyCents &&
      !plausible
    ) {
      await handOff(
        userId,
        action,
        `The call says ${company} lowered the bill to ${formatCents(lowerTo)} a month, from ${formatCents(monthlyCents)}. Check it on the next bill before it counts.`,
        readAs("price_check"),
        options,
      );
    } else if (
      (result.outcome === "lowered" || withinLimit) &&
      lowerTo !== null &&
      monthlyCents !== null &&
      lowerTo < monthlyCents
    ) {
      await setStatus(
        userId,
        action,
        "done",
        {
          agentState: "finished",
          confirmedAnnualCents: (monthlyCents - lowerTo) * 12,
          userTodo: null,
        },
        options,
        readAs("lowered"),
      );
      if (withinLimit) {
        await note(
          userId,
          action.id,
          `Accepted on the call, within your limit: ${result.offer ?? "a lower price"}.`,
          client,
        );
      }
      await track(userId, "agent_call_lowered", { action_type: action.type });
    } else if (result.outcome === "offer") {
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          agentState: "confirming",
          userTodo: `${company} offered ${result.offer ?? "a new plan"}. Nothing was accepted: say yes or no on your actions page.`,
        },
        options,
        readAs("offer"),
      );
    } else if (result.outcome === "needs_person") {
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          agentState: "handed_off",
          handoffReason: "The provider will only talk to the account holder.",
          userTodo: `${company} will only discuss the account with you. Our team will set up a three-way call.`,
        },
        options,
        readAs("needs_person"),
      );
    } else {
      await handOff(
        userId,
        action,
        `On the call: ${summary}`,
        readAs(
          result.outcome === "refused" || result.outcome === "no_answer"
            ? result.outcome
            : "unclear",
        ),
        options,
      );
    }
  } catch (error) {
    // Waiting again, so the result can be sent again rather than left half done.
    await changeCase(
      userId,
      action.id,
      { type: "reply_released", at: now, channel: "voice" },
      (tx) =>
        tx.action.updateMany({
          where: { id: action.id, userId, agentState: "working" },
          data: { agentState: "waiting_reply" },
        }),
      client,
    );
    throw error;
  }
  return "acted";
}

// The person's answer to an offer made on the call. Accepting goes to the team to put in
// place with the provider; declining closes the action.
export async function answerOffer(
  userId: string,
  actionId: string,
  accept: boolean,
  { client = defaultClient, now = new Date(), notify = sendStatusEmail }: Options = {},
): Promise<void> {
  const action = await loadAction(userId, actionId, client);
  if (
    !action ||
    !isCallAction(action.type) ||
    action.status !== "waiting_on_user" ||
    action.agentState !== "confirming"
  ) {
    throw new AnswerError("There's no offer waiting on you for this one.");
  }
  const options = { client, now, notify };
  if (accept) {
    await handOff(
      userId,
      action,
      "The person accepted the offer made on the call; put it in place.",
      { type: "offer_answered", channel: "owner", accepted: true },
      options,
    );
  } else {
    await setStatus(
      userId,
      action,
      "failed",
      { agentState: "finished", userTodo: null, failureReason: "The person declined the offer." },
      options,
      { type: "offer_answered", channel: "owner", accepted: false },
    );
  }
  await note(
    userId,
    action.id,
    accept ? "You accepted the offer." : "You declined the offer; nothing changes.",
    client,
  );
  await track(userId, accept ? "call_offer_accepted" : "call_offer_declined", {});
}

// The job behind a simulated call: works out the provider's answer and hands it back
// through the same path a real provider's result takes.
export async function simulatedCallResult(
  userId: string,
  actionId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<void> {
  const action = await loadAction(userId, actionId, client);
  const token = (
    await scopedFor(userId, client).actions.findFirst({
      where: { id: actionId },
      select: { replyToken: true },
    })
  )?.replyToken;
  if (!action || !token) return;
  const { monthlyCents } = billFacts(action);
  const target = targetCents(action);
  if (monthlyCents === null || target === null) return;
  await handleCallResult(
    token,
    simulatedCall(action.id, merchantOf(action), monthlyCents, target),
    {
      client,
    },
  );
}

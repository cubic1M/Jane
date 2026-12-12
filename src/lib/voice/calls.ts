import { isPracticeUser } from "@/lib/practice/ids";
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
import {
  callRead,
  goAhead,
  keptUnread,
  ownerOnOffer,
  taken as takenToRead,
  toTeam,
} from "@/lib/case/choices";
import type { CallRead } from "@/lib/case/events";
import { arrivalKey, readKey } from "@/lib/case/inbound";
import { advanceCase, appendCaseEvent, moveCase, withCase } from "@/lib/case/log";
import { draftAiPart } from "@/lib/case/draft-ai";
import { PLACEHOLDERS, draftMessage, draftPayload } from "@/lib/drafts";
import { checkGuardrails } from "@/lib/guardrails";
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
  // The door: a practice case's calls are text, played by the practice; nothing starts a real one.
  if (isPracticeUser(userId)) throw new Error("A practice case never starts a call");
  const options = { client, now, notify };
  // Belt and braces: only the person's own yes on this bill starts a call.
  if (action.decision.source === "rule" || action.decision.source === "auto") {
    await handOff(
      userId,
      action,
      "Calls need the person's own yes; a rule can't start one.",
      "rule_cannot_call",
      options,
      {
        decision: toTeam("call", "rule_cannot_call", {
          facts: { approvedFrom: action.decision.source },
        }),
      },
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
      { decision: toTeam("call", "calls_off") },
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
      {
        decision: toTeam("call", "call_facts_missing", {
          facts: {
            hasPhone: Boolean(phone),
            hasTarget: target !== null,
            hasPrice: monthlyCents !== null,
          },
        }),
      },
    );
    return "handed_off";
  }

  const finding = action.decision.finding;
  const asked = Date.now();
  const draft = await draftMessage(action.type, finding, {
    useClaude: !isTrialUser(userId),
    client: meteredClaude(userId),
  });
  const ai = draftAiPart(draft, Date.now() - asked);
  const prepared = draftPayload(action.type, finding);
  if (!draft || !prepared) {
    await handOff(userId, action, "No call script for this request.", "no_call_script", options, {
      decision: toTeam("call", "no_call_script", { ai }),
    });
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
  const checked = checkGuardrails(script, allowed, "bill_negotiation");
  const prices = { monthlyCents, targetCents: target, draftedBy: draft.kind };
  if (!checked.ok) {
    await handOff(
      userId,
      action,
      "The call script didn't pass Jane's checks; it needs a person.",
      "script_check",
      options,
      {
        decision: toTeam("call", "script_check", {
          facts: { ...prices, failedChecks: checked.issues },
          ai,
        }),
      },
    );
    return "handed_off";
  }

  // The call is placed once: the script, the case and the simulated provider's answer (a job; real
  // companies are never called here) are written together, and only while the case waits for it.
  const placed = await setStatus(
    userId,
    action,
    (messageId) => ({ type: "request_sent", channel: "voice", messageId }),
    { agentNextAt: null, userTodo: null },
    options,
    {
      message: {
        direction: "outbound",
        to: `tel:${phone}`,
        from: "Jane",
        subject: "Phone call",
        body: script,
      },
      jobs: [{ kind: "voice_simulated_result", payload: { userId, actionId: action.id } }],
      decision: goAhead("call", { facts: prices, ai }),
    },
  );
  if (!placed) return "called";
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
  // This result, delivered once or twice, is logged once.
  const arrival = arrivalKey(
    "call",
    action.id,
    JSON.stringify([result.outcome, result.transcript, result.newMonthlyCents, result.offer]),
  );
  // The result is kept either way, and taken only by the first while the agent waits for it: two at
  // once both saw the call waiting, and each sent its own "done" email.
  const taken = await withCase(
    userId,
    action.id,
    async (tx, held) => {
      if (!held) return null;
      const known = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: { in: [arrival, `kept:${arrival}`] } },
        select: { id: true },
      });
      const read = await tx.caseEvent.findFirst({
        where: { userId, dedupeKey: readKey(arrival) },
        select: { id: true },
      });
      const waiting = held.state.agent === "waiting_reply" && held.state.status === "in_progress";
      // Seen before: only one given back unread is taken again.
      if (known && (read || !waiting)) return null;
      const { id: messageId } = await tx.agentMessage.create({ data: heard, select: { id: true } });
      const claimed = waiting
        ? await moveCase(
            tx,
            held,
            { type: "reply_taken", at: now, channel: "voice", messageId },
            {
              ...(known ? {} : { dedupeKey: arrival }),
              decision: takenToRead("voice", { again: Boolean(known) }),
            },
          )
        : null;
      if (!claimed) {
        await appendCaseEvent(
          tx,
          held,
          { type: "reply_kept", at: now, channel: "voice", messageId, why: "not_waiting" },
          { dedupeKey: `kept:${arrival}`, decision: keptUnread("voice", "not_waiting") },
        );
      }
      return claimed ? messageId : null;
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
    const decided = (read: CallRead) =>
      callRead(read, {
        heard: result.outcome,
        monthlyCents,
        newMonthlyCents: Number.isSafeInteger(lowerTo) ? lowerTo : null,
        acceptsSimpleOffers: action.user.acceptSimpleOffers,
        withinTheirLimit: withinLimit,
        lowestBelievedPercent: Math.round(AGENT_CALL_LOWEST_SHARE * 100),
      });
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
        { dedupeKey: readKey(arrival), decision: decided("price_check") },
      );
    } else if (
      (result.outcome === "lowered" || withinLimit) &&
      lowerTo !== null &&
      monthlyCents !== null &&
      lowerTo < monthlyCents
    ) {
      const lowered = await setStatus(
        userId,
        action,
        readAs("lowered"),
        { confirmedAnnualCents: (monthlyCents - lowerTo) * 12, userTodo: null },
        options,
        { dedupeKey: readKey(arrival), decision: decided("lowered") },
      );
      if (!lowered) return "kept";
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
        readAs("offer"),
        {
          userTodo: `${company} offered ${result.offer ?? "a new plan"}. Nothing was accepted: say yes or no on your actions page.`,
        },
        options,
        { dedupeKey: readKey(arrival), decision: decided("offer") },
      );
    } else if (result.outcome === "needs_person") {
      await setStatus(
        userId,
        action,
        readAs("needs_person"),
        {
          handoffReason: "The provider will only talk to the account holder.",
          userTodo: `${company} will only discuss the account with you. Our team will set up a three-way call.`,
        },
        options,
        { dedupeKey: readKey(arrival), decision: decided("needs_person") },
      );
    } else {
      const read =
        result.outcome === "refused" || result.outcome === "no_answer" ? result.outcome : "unclear";
      await handOff(userId, action, `On the call: ${summary}`, readAs(read), options, {
        decision: decided(read),
      });
    }
  } catch (error) {
    // Waiting again, so the result can be sent again rather than left half done.
    await advanceCase(
      userId,
      action.id,
      { type: "reply_released", at: now, channel: "voice" },
      {},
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
  const answered = { type: "offer_answered", channel: "owner", accepted: accept } as const;
  const decision = ownerOnOffer(accept);
  const done = accept
    ? await handOff(
        userId,
        action,
        "The person accepted the offer made on the call; put it in place.",
        answered,
        options,
        { decision },
      )
    : await setStatus(
        userId,
        action,
        answered,
        { userTodo: null, failureReason: "The person declined the offer." },
        options,
        { decision },
      );
  if (!done) throw new AnswerError("There's no offer waiting on you for this one.");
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

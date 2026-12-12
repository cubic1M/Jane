import { conciergeMode, onSampleDataOnly } from "@/lib/concierge-mode";
import { log } from "@/lib/log";
import { isTrialUser } from "@/lib/trial-ids";
import { randomBytes } from "node:crypto";
import {
  AGENT_ACTION_TYPES,
  AGENT_REQUESTS,
  CANCEL_CONFIRM_DEFAULT_DAYS,
  CANCEL_CONFIRM_GRACE_DAYS,
  CANCEL_DATA_FRESH_DAYS,
  AGENT_FOLLOW_UP_DAYS,
  AGENT_HOLD_HOURS,
  AGENT_MAX_AUTO_ANSWERS,
  AGENT_MAX_BODY,
  AGENT_MAX_FOLLOW_UPS,
  AGENT_SIGNATURE,
} from "@/config/agent";
import { CHARGES_PER_YEAR } from "@/config/detection";
import { normalizeMerchant } from "@/data-sources/merchant";
import type { ActionType, DecisionSource, PrismaClient } from "@/generated/prisma/client";
import { sendStatusEmail } from "@/lib/action-emails";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import {
  cancelWatch,
  goAhead,
  keptUnread,
  ownerAnswered,
  readingGaveUp,
  readPlain,
  readQuestion,
  realAccount,
  takeOn,
  timer as timerChoice,
  toTeam,
  type ReadingFacts,
  type Route,
} from "@/lib/case/choices";
import type { CaseEvent, QuestionNext, ReplyKept, ReplyOutcome, SendKind } from "@/lib/case/events";
import { advanceCase, moveCase, recordDecision, withCase } from "@/lib/case/log";
import { transition } from "@/lib/case/transition";
import { draftMessage, draftPayload } from "@/lib/drafts";
import { checkGuardrails, type GuardrailIssue } from "@/lib/guardrails";
import { hit } from "@/lib/rate-limit";
import { enqueueJob, runHeld, runJob, type JobAttempt, type JobPayload } from "@/lib/jobs";
import { arrivalKey, holdReply, isDuplicate, readKey, takeReply } from "@/lib/case/inbound";
import { cancelsFromOwnAccountOnly, companyFacts } from "@/lib/merchants";
import {
  agentFromAddress,
  fromTheCompany,
  mailMode,
  replyAddress,
  sendAgentMail,
  tokenFromAddress,
} from "./mail";
import { aiPartOf, readReply, readReplyByRules } from "./read-reply";
import { findSupportContact } from "./find-contact";
import { composeAnswer, whatIsAsked } from "./auto-answer";
import { simulatedAddress } from "./simulated-company";
import { practiceReply } from "@/lib/practice/engine/reply";
import { checkNextBill } from "@/lib/practice/engine/referee";
import { practiceStep } from "@/lib/practice/engine/step";
import { isPracticeUser } from "@/lib/practice/ids";
import { practiceClaimed } from "@/lib/practice/engine/facts";
import {
  AUTO_ANSWER_MARK,
  executeSend,
  knownFacts,
  mailModeFor,
  pendingSend,
  planSend,
  recipientFor,
  sendAnswer,
  type PlannedSend,
  type StepResult,
} from "./send";
import { confirmSwitches, startSwitch, switchOf } from "./switch";
import {
  confirmInsuranceSwitches,
  insuranceSwitchOf,
  startInsuranceSwitch,
} from "@/lib/insurance/switch";
import { isCallAction, startCall } from "@/lib/voice/calls";
import { DAY_MS, dayStartUtc, isoDay } from "@/lib/dates";
import { ownedBy, type OnlyPeople } from "@/lib/only-people";
import { meteredClaude } from "@/lib/claude-budget";
import { systemDb } from "@/lib/system-db";
import { holderName } from "@/lib/holder-name";
import {
  AnswerError,
  canAgentWork,
  fill,
  handOff,
  loadAction,
  merchantOf,
  note,
  record,
  setStatus,
  type LoadedAction,
  type Options,
} from "./action";

const WHY = "The agent's cron and reply links: finds actions across people, nobody is signed in";

// The action agent (spec step 51). An approved action of a type in AGENT_ACTION_TYPES is
// worked by the agent instead of the team: it emails the company from Jane's address,
// reads the reply, follows up, and passes the action to the team (with the reason) when
// it can't go on. Nothing here runs for an action that isn't approved.

export const isAgentAction = (type: ActionType) => AGENT_ACTION_TYPES.includes(type);

// The start of the hand-off reason when a company has no support email, so the actions can
// be picked up again once the team adds one.
const NO_SUPPORT_EMAIL = "No support email in the merchant directory for";

// Called when an action is approved: hands it to the agent and queues its first step.
// Returns the job, so a request can run it straight away.
export async function startAgent(
  userId: string,
  actionId: string,
  {
    client = defaultClient,
    now = new Date(),
    source = "card",
    once = false,
  }: Options & {
    source?: DecisionSource;
    // Start it only when nothing has: a second caller meeting an action already started gets an
    // AgentAlreadyStarted instead of a second job (two retries of one tap).
    once?: boolean;
  } = {},
): Promise<string> {
  // Approvals made outside the app wait out the time to take them back.
  const holdHours = AGENT_HOLD_HOURS[source as keyof typeof AGENT_HOLD_HOURS] ?? 0;
  const startAt = new Date(now.getTime() + holdHours * 60 * 60 * 1000);
  // The agent takes it on and its first step is queued, together: a queue that is down leaves
  // the action as it was, so a retry can start it (the resume lookup finds an action whose agent
  // never started).
  return withCase(
    userId,
    actionId,
    async (tx, held) => {
      const taken = held
        ? await moveCase(
            tx,
            held,
            {
              type: "started",
              at: now,
              ...(holdHours ? { holdUntil: startAt.toISOString() } : {}),
            },
            {
              data: { agentNextAt: startAt, replyToken: randomBytes(16).toString("hex") },
              decision: takeOn(source, holdHours),
            },
          )
        : null;
      if (once && !taken) throw new AgentAlreadyStarted();
      return enqueueJob(
        "agent_step",
        { userId, actionId },
        { client, now, runAt: startAt, within: tx },
      );
    },
    client,
  );
}

export class AgentAlreadyStarted extends Error {
  constructor() {
    super("That action has already been started.");
  }
}

// What kind of request it is, for the record of which ways were open to it.
function routeOf(action: LoadedAction): Route {
  if (switchOf(action.decision.options)) return "switch";
  if (insuranceSwitchOf(action.decision.options)) return "insurance_switch";
  return isCallAction(action.type) ? "call" : "email";
}

// The timer on a case waiting for its company: what follows is the case table's to say.
const followUpDue = (action: LoadedAction, now: Date) =>
  ({
    type: "follow_up_due",
    at: now,
    channel: "email",
    sentSoFar: action.agentFollowUps,
  }) as const;

type How = Required<Pick<Options, "client" | "now" | "notify">> & { deliver: typeof sendAgentMail };

// Runs the send just planned (./send.ts), here and now. A failure is the job's to retry; it is
// thrown on, so the caller knows the email hasn't left.
async function sendNow(planned: PlannedSend, how: How): Promise<StepResult> {
  let result: StepResult = "waiting";
  let failure: { error: unknown } | null = null;
  await runHeld(planned, {
    client: how.client,
    now: how.now,
    handlers: {
      agent_send: async (payload, attempt) => {
        try {
          result = await executeSend(payload, attempt, { ...how, send: how.deliver });
        } catch (error) {
          failure = { error };
          throw error;
        }
      },
    },
  });
  if (failure) throw (failure as { error: unknown }).error;
  return result;
}

// One step: the first email, a follow-up when one is due, or a hand-off.
export async function agentStep(
  userId: string,
  actionId: string,
  {
    client = defaultClient,
    now = new Date(),
    send: deliver = sendAgentMail,
    notify = sendStatusEmail,
    timer,
  }: Options & {
    // Set when a timer woke this step: the moment it was set for and the action's revision then.
    timer?: { wakeAt: string; revision: number };
  } = {},
): Promise<StepResult> {
  const action = await loadAction(userId, actionId, client);
  // A practice case waiting for next month's bill is the agent's to check, though a switch isn't.
  const billDue =
    isPracticeUser(userId) &&
    action?.agentState === "switching" &&
    action.status === "in_progress" &&
    action.decision.choice === "yes";
  if (!action || (!billDue && !canAgentWork(action))) return "skipped";
  // The case has moved on since the timer was set: whatever moved it set its own.
  if (
    timer &&
    (action.agentNextAt?.toISOString() !== timer.wakeAt || action.revision !== timer.revision)
  ) {
    return "skipped";
  }
  const options = { client, now, notify };
  // Someone who now has real data: what was started for the demo bank mustn't go to a real company.
  if (!(await conciergeMode(userId, { client }))) {
    await handOff(
      userId,
      action,
      "This account has real data now, and the agent doesn't act on it.",
      "real_account",
      options,
      { decision: toTeam(routeOf(action), "real_account") },
    );
    return "handed_off";
  }

  // Only a practice person's case may say it is a practice: one that says so under anyone else is
  // not worked, whatever made it (a business case for a real company doesn't exist yet).
  if (!isPracticeUser(userId) && practiceClaimed(action.decision.finding.evidence)) {
    await handOff(
      userId,
      action,
      "This is marked as a practice case but isn't one, so the agent won't act on it.",
      "real_account",
      options,
      { decision: toTeam(routeOf(action), "real_account") },
    );
    return "handed_off";
  }
  // A practice case is worked by its own step (src/lib/practice/engine/step.ts).
  if (isPracticeUser(userId)) {
    return practiceStep(userId, action, {
      client,
      now,
      notify,
      send: (planned) => sendNow(planned, { client, now, notify, deliver }),
      checkBill: checkNextBill,
    });
  }

  // A switch to an option the person picked (spec steps 76–77) replaces the usual request.
  if (switchOf(action.decision.options)) return startSwitch(userId, action, options);
  // Spec step 105: an insurance switch is bound through the insurance partner.
  if (insuranceSwitchOf(action.decision.options)) {
    return startInsuranceSwitch(userId, action, options);
  }

  // Bills are negotiated by phone (src/lib/voice/calls.ts), once.
  if (isCallAction(action.type)) {
    if (action.agentMessages.length > 0) return "waiting";
    return (await startCall(userId, action, options)) === "called" ? "sent" : "handed_off";
  }
  if ((await mailModeFor(userId, client)) === "off") {
    await handOff(userId, action, "Email for the agent isn't set up yet.", "email_off", options, {
      decision: toTeam("email", "email_off"),
    });
    return "handed_off";
  }
  if (!action.company) {
    await handOff(
      userId,
      action,
      action.type === "recover_bank_fees"
        ? "We don't know which bank holds this account (it was imported from a file). Contact the bank by hand, or link the account so Jane knows."
        : "This request covers more than one company; a person needs to pick which one.",
      "no_company",
      options,
      { decision: toTeam("email", "no_company") },
    );
    return "handed_off";
  }
  const chosen = (action.decision.options ?? {}) as Record<string, unknown>;
  if (action.type === "request_refund" && chosen.method === "dispute") {
    await handOff(
      userId,
      action,
      "The person chose to dispute this with their card; that goes to the card company, not the merchant.",
      "dispute",
      options,
      { decision: toTeam("email", "dispute") },
    );
    return "handed_off";
  }
  // Some companies only cancel from the account holder's own page: the person gets the
  // link, and Jane confirms by watching for the next charge.
  if (
    action.type === "cancel_subscription" &&
    chosen.plan !== "downgrade" &&
    action.agentMessages.length === 0
  ) {
    const { merchant: row } = await companyFacts(action.company, { client });
    if (row?.cancelUrl && cancelsFromOwnAccountOnly(row)) {
      await setStatus(
        userId,
        action,
        {
          type: "self_cancel_asked",
          channel: "owner",
          confirmAfter: isoDay(confirmDate(action.decision.finding.evidence, dayStartUtc(now))),
        },
        {
          agentNextAt: null,
          selfServiceUrl: row.cancelUrl,
          // Jane watches for the next charge from now, whether or not the person says
          // they've cancelled (spec step 61).
          confirmAfter: confirmDate(action.decision.finding.evidence, dayStartUtc(now)),
          userTodo: `${action.company} only cancels from your own account. Open their cancel page and cancel. Jane watches for the next charge, so you don't need to tell Jane (you can tap "I've cancelled" if you like).`,
        },
        options,
        { decision: goAhead("own_cancel") },
      );
      await note(userId, action.id, `Asked you to cancel on ${action.company}'s own page.`, client);
      return "waiting";
    }
  }
  const to = await recipientFor(userId, action, client);
  if (!to) {
    await handOff(
      userId,
      action,
      `${NO_SUPPORT_EMAIL} ${merchantOf(action)}. Add or confirm one on /admin/merchants and the agent takes it from there, or contact them by hand.`,
      "no_support_email",
      options,
      // Jane looks for one on the company's own site, for the team to confirm (step 64).
      {
        decision: toTeam("email", "no_support_email"),
        jobs: [{ kind: "find_support_contact", payload: { userId, actionId: action.id } }],
      },
    );
    return "handed_off";
  }

  // An email already on its way (its job waiting to try again) is the one that goes.
  if (await pendingSend(action.id, client)) return "waiting";
  const first = action.agentMessages[0];
  const next = new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);
  const how = { client, now, notify, deliver };
  // Decides on the email and sends it. Only one runner gets to decide: two steps for one action (a
  // double-click on /admin/merchants, a job run again) both read it before either wrote.
  const plan = async (send: "request" | "follow_up") => {
    const planned = await planSend(
      userId,
      action.id,
      {
        event:
          send === "request"
            ? { type: "request_due", at: now, channel: "email" }
            : followUpDue(action, now),
        decision:
          send === "request"
            ? goAhead("email")
            : timerChoice(action.agentFollowUps, AGENT_MAX_FOLLOW_UPS, "follow_up"),
        send,
        data: {
          agentNextAt: next,
          ...(send === "follow_up" ? { agentFollowUps: { increment: 1 } } : {}),
        },
        where: { agentNextAt: action.agentNextAt, agentFollowUps: action.agentFollowUps },
      },
      { client, now },
    );
    return planned ? sendNow(planned, how) : "waiting";
  };
  if (!first) return plan("request");

  // Already written: follow up if nothing came back in time, then pass it on. Not while the
  // company's question waits on the person: the next message to them is the answer.
  if (action.agentState !== "waiting_reply" || action.status !== "in_progress") return "waiting";
  if (action.agentNextAt && action.agentNextAt > now) return "waiting";
  const due = followUpDue(action, now);
  const state = { status: action.status, agent: action.agentState };
  if (transition(state, due).state.agent === "handed_off") {
    await handOff(
      userId,
      action,
      `No reply from ${merchantOf(action)} after ${AGENT_MAX_FOLLOW_UPS} follow-ups.`,
      due,
      options,
      { decision: timerChoice(action.agentFollowUps, AGENT_MAX_FOLLOW_UPS, "team") },
    );
    return "handed_off";
  }
  return plan("follow_up");
}

// A company's reply, by the token in the address it was sent to. Every reply is kept on
// the timeline; it's acted on only while the agent is waiting for one.
export async function handleReply(
  toAddress: string,
  mail: { from: string; subject: string; body: string; verified?: boolean },
  {
    client = defaultClient,
    now = new Date(),
    read = readReply,
    notify = sendStatusEmail,
    send: deliver = sendAgentMail,
  }: Options = {},
): Promise<"acted" | "kept" | "unknown"> {
  const token = tokenFromAddress(toAddress);
  // A system lookup by the reply token; everything after it is scoped to that person.
  const found = token
    ? await systemDb(WHY, client).action.findUnique({
        where: { replyToken: token },
        select: { id: true, userId: true },
      })
    : null;
  if (!found) return "unknown";
  const { userId } = found;
  const action = await loadAction(userId, found.id, client);
  if (!action) return "unknown";
  const inbound = {
    direction: "inbound" as const,
    to: toAddress,
    from: mail.from,
    subject: mail.subject,
    body: mail.body,
  };

  // Only the company Jane wrote to, while Jane waits for it, and only once: anyone in that email
  // thread holds the token, and a provider can deliver the same reply twice. Anything else is
  // kept on the timeline unread, so it costs no Claude and changes nothing.
  const sentTo = action.agentMessages[0]?.toAddress ?? "";
  const repeat = await scopedFor(userId, client).agentMessages.findFirst({
    where: {
      actionId: action.id,
      direction: "inbound",
      // Only one that was read: a copy kept unread (unverified, say) mustn't block the real one.
      outcome: { not: null },
      fromAddress: mail.from,
      subject: mail.subject.slice(0, 300),
      body: mail.body.slice(0, AGENT_MAX_BODY),
    },
    select: { id: true },
  });
  if (repeat) return "kept";
  // Unverified: the From line is only what the sender wrote (src/lib/agent/received-email.ts).
  const unread: ReplyKept | null =
    mail.verified !== true
      ? "unverified"
      : !fromTheCompany(mail.from, sentTo)
        ? "other_sender"
        : !canAgentWork(action) || action.agentState !== "waiting_reply"
          ? "not_waiting"
          : null;
  // This delivery of this reply: delivered again, it is logged once.
  const arrival = arrivalKey(
    "reply",
    action.id,
    JSON.stringify([mail.from, mail.subject, mail.body]),
  );
  const keep = async (why: ReplyKept) => {
    try {
      await record(userId, action.id, inbound, null, client, {
        event: (messageId) => ({ type: "reply_kept", at: now, channel: "email", messageId, why }),
        dedupeKey: `kept:${arrival}:${why}`,
        decision: keptUnread("email", why, {
          verified: mail.verified === true,
          fromTheCompany: fromTheCompany(mail.from, sentTo),
        }),
      });
    } catch (error) {
      if (!isDuplicate(error)) throw error;
    }
  };
  if (unread) {
    await keep(unread);
    return "kept";
  }
  // One reply at a time: two at once both saw "waiting". Kept, taken, and the reading of it
  // queued, together.
  const claim = await takeReply(userId, action.id, arrival, inbound, { client, now });
  if (claim.kind === "again") return "kept";
  if (claim.kind === "busy") {
    await keep("taken");
    return "kept";
  }
  // Read here and now. If it can't be, the job stays to try again, and the caller is told.
  let failure: { error: unknown } | null = null;
  await runHeld(claim.job, {
    client,
    now,
    handlers: {
      agent_reply: async (payload, attempt) => {
        try {
          await readTakenReply(payload, attempt, { client, now, read, notify, send: deliver });
        } catch (error) {
          failure = { error };
          throw error;
        }
      },
    },
  });
  if (failure) throw (failure as { error: unknown }).error;
  return "acted";
}

// The job that reads a taken reply: at once in the request that brought it, and again from the
// queue if that didn't finish. Reads it only while it is still this reply's turn.
export async function readTakenReply(
  { userId, actionId, messageId, key }: JobPayload,
  attempt: JobAttempt,
  {
    client = defaultClient,
    now = new Date(),
    read = readReply,
    notify = sendStatusEmail,
    send: deliver = sendAgentMail,
  }: Options = {},
): Promise<void> {
  if (!actionId || !messageId || !key) throw new Error("This job needs an action and its message");
  const action = await loadAction(userId, actionId, client);
  if (!action || action.decision.choice !== "yes" || action.decision.undoneAt !== null) return;
  const message = await scopedFor(userId, client).agentMessages.findFirst({
    where: { id: messageId, actionId, direction: "inbound" },
    select: { fromAddress: true, subject: true, body: true },
  });
  if (!message) return;
  if (!(await holdReply(userId, actionId, { messageId, key }, { client, now }))) return;
  const held = await loadAction(userId, actionId, client);
  if (!held) return;
  try {
    await actOnReply(
      userId,
      held,
      { from: message.fromAddress, subject: message.subject, body: message.body },
      messageId,
      key,
      { client, now, read, notify, deliver },
    );
  } catch (error) {
    // Waiting again, so the reply can be tried again rather than left half done.
    await advanceCase(
      userId,
      actionId,
      { type: "reply_released", at: now, channel: "email" },
      {},
      client,
    );
    if (attempt.attempts >= attempt.maxAttempts) {
      await handOff(
        userId,
        held,
        "The company's reply needs a person to read it.",
        "unread_reply",
        { client, now, notify },
        { decision: readingGaveUp(attempt.attempts, attempt.maxAttempts) },
      );
      return;
    }
    throw error;
  }
}

// What the reply that just came in calls for next, run in the same request: whatever is due for
// its action. A failure stays queued for the clock.
export async function runNextFor(
  toAddress: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<void> {
  const token = tokenFromAddress(toAddress);
  const found = token
    ? await systemDb(WHY, client).action.findUnique({
        where: { replyToken: token },
        select: { id: true },
      })
    : null;
  if (found) await runQueuedFor([found.id], { client });
}

async function actOnReply(
  userId: string,
  action: LoadedAction,
  mail: { from: string; subject: string; body: string },
  messageId: string,
  arrival: string,
  {
    client,
    now,
    read,
    notify,
    deliver,
  }: {
    client: PrismaClient;
    now: Date;
    read: typeof readReply;
    notify: typeof sendStatusEmail;
    deliver: typeof sendAgentMail;
  },
): Promise<void> {
  // A practice vendor's reply is read by the practice's own rules.
  if (isPracticeUser(userId)) {
    await practiceReply(userId, action, mail, messageId, arrival, {
      client,
      now,
      notify,
      run: (planned) => sendNow(planned, { client, now, notify, deliver }),
    });
    return;
  }
  // A sample person's simulated company is read by the rules: it can't cost anything.
  const sample = isTrialUser(userId);
  const reading = sample
    ? readReplyByRules(mail.body.slice(0, AGENT_MAX_BODY))
    : await read(
        { subject: mail.subject, body: mail.body.slice(0, AGENT_MAX_BODY) },
        { client: meteredClaude(userId) },
      );
  const ai = aiPartOf(reading);
  const how: ReadingFacts = {
    source: reading.source,
    ...(reading.source === "rules"
      ? { rulesBecause: sample ? "sample_person" : ai ? "ai_answer_not_used" : "ai_off" }
      : {}),
    ai,
  };
  await scopedFor(userId, client).agentMessages.updateMany({
    where: { id: messageId },
    data: { outcome: reading.outcome, summary: reading.summary },
  });
  const readAs = (outcome: ReplyOutcome, next?: QuestionNext) =>
    ({
      type: "reply_read",
      channel: "email",
      messageId,
      outcome,
      ...(next ? { next } : {}),
    }) as const;
  await logAudit(
    SYSTEM_ACTOR,
    "agent_reply_received",
    { type: "action", id: action.id },
    {
      user_id: userId,
      outcome: reading.outcome,
    },
  );

  const options = { client, now, notify };
  const merchant = merchantOf(action);
  // The reading is logged once for this delivery.
  const once = { dedupeKey: readKey(arrival) };
  switch (reading.outcome) {
    case "done":
      if (
        await setStatus(
          userId,
          action,
          readAs("done"),
          { agentNextAt: null, userTodo: null },
          options,
          { ...once, decision: readPlain(how, "done") },
        )
      ) {
        await track(userId, "agent_action_done", { action_type: action.type });
      }
      break;
    case "needs_info": {
      const question = reading.question ?? reading.summary;
      // The email itself too: its text can steer how Claude words the question.
      const asked = whatIsAsked(`${question}\n${mail.body.slice(0, AGENT_MAX_BODY)}`);
      // Each answer sends some of the person's details, so only a few before they're asked.
      const answeredBefore = action.agentMessages.filter((m) =>
        m.body.includes(AUTO_ANSWER_MARK),
      ).length;
      const questionFacts = (knowsThem: boolean) => ({
        asked: asked.kind,
        factsAsked: asked.kind === "facts" ? asked.facts : [],
        knowsThem,
        answersSoFar: answeredBefore,
        answerLimit: AGENT_MAX_AUTO_ANSWERS,
      });
      if (asked.kind === "never") {
        // Jane never gives these out; a request for them by email is unusual.
        await setStatus(
          userId,
          action,
          readAs("needs_info", "never_share"),
          {
            handoffReason: "The company asked for something Jane never shares.",
            agentNextAt: null,
            userTodo: `${merchant} asked: ${question} Jane never shares that, and it's unusual to ask by email. Don't reply with it; if you think it's genuine, contact ${merchant} yourself. Our team will follow up.`,
          },
          options,
          { ...once, decision: readQuestion(how, "never_share", questionFacts(false)) },
        );
        await note(userId, action.id, `${merchant} asked for something Jane never shares.`, client);
        break;
      }
      // Answered from the person's own data when Jane knows everything asked.
      const facts =
        asked.kind === "facts" &&
        composeAnswer(asked.facts, await knownFacts(userId, action, client))
          ? asked.facts
          : null;
      if (facts && answeredBefore < AGENT_MAX_AUTO_ANSWERS) {
        // Not if the case moved on while the reply was being read.
        const planned = await planSend(
          userId,
          action.id,
          {
            event: { ...readAs("needs_info", "answer"), at: now },
            decision: readQuestion(how, "answer", questionFacts(true)),
            send: "answer",
            facts,
            ...once,
          },
          { client, now },
        );
        // The reply is read; an answer that doesn't go now is its job's to try again.
        if (planned) await sendNow(planned, { client, now, notify, deliver }).catch(() => {});
        break;
      }
      await setStatus(
        userId,
        action,
        readAs("needs_info", "ask"),
        {
          agentNextAt: null,
          userTodo: `${merchant} asked: ${question} Answer on your actions page and Jane will reply.`,
        },
        options,
        { ...once, decision: readQuestion(how, "ask", questionFacts(facts !== null)) },
      );
      break;
    }
    case "needs_person":
      await setStatus(
        userId,
        action,
        readAs("needs_person"),
        {
          handoffReason: "The company wants to hear from the account holder directly.",
          agentNextAt: null,
          userTodo: `${merchant} wants to hear from you directly: ${reading.summary}`,
        },
        options,
        { ...once, decision: readPlain(how, "needs_person") },
      );
      break;
    case "refused":
      await handOff(
        userId,
        action,
        `${merchant} said no by email: "${reading.summary}" A call may still work.`,
        readAs("refused"),
        options,
        { ...once, decision: readPlain(how, "refused") },
      );
      break;
    default:
      await handOff(
        userId,
        action,
        "The company's reply needs a person to read it.",
        readAs("unclear"),
        options,
        { ...once, decision: readPlain(how, "unclear") },
      );
  }
}

// Card, account or other long numbers never go out in an answer: the person gives the last 4.
const LONG_NUMBER = /\d[\d\s-]{10,}\d/;
const MAX_ANSWER = 1_000;

// A phone number Jane would be passing on: shaped like one ("+1 …", "(555) …", "555-123-4567"), or
// any number after "call", "text" or "reach me". A shorter number a company asked for, named or
// not ("Account number 4402918837"), isn't one; anything long is LONG_NUMBER's.
const A_NUMBER = /\+?\(?\d[\d\s().-]{4,}\d/g;
// "Call, text or reach me at": a number to contact. "Phone" or "mobile" says what a number is
// about, and a phone bill's account number is what a company asks for when Jane negotiates it, so
// a named account, plan or customer number after the word wins ("My phone plan account …").
const CONTACT_WORDS = /\b(?:call|text|reach|ring|whatsapp|signal|telegram)\b[^.!?]{0,20}$/i;
const DEVICE_WORDS = /\b(?:phone|cell|mobile|tel)\b[^.!?]{0,20}$/i;
const NAMED_AFTER_DEVICE =
  /\b(?:phone|cell|mobile|tel)\b.*\b(?:account|acct|plan|customer|member|policy|order|reference|ref|invoice|case|ticket|id)\b[^.!?]{0,15}$/i;
const PHONE_SHAPED = /^(?:\+\d.*|.*\(\d{3}\).*|1?[\s.-]?\d{3}[\s.-]\d{3}[\s.-]\d{4})$/;

function hasPhoneNumber(words: string): boolean {
  for (const match of words.matchAll(A_NUMBER)) {
    const number = match[0].trim();
    if (number.replace(/\D/g, "").length < 7) continue;
    const before = words.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0);
    if (CONTACT_WORDS.test(before) || PHONE_SHAPED.test(number)) return true;
    if (DEVICE_WORDS.test(before) && !NAMED_AFTER_DEVICE.test(before)) return true;
  }
  return false;
}
// What would send a company's money or contact somewhere else, written into an answer Jane signs:
// an email address (the account's own is allowed, below), a phone number, a web address, or a way
// to pay. The answer is also one paragraph, so it can't add a sign-off and a "P.S. from Jane".
const EMAIL_IN = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const WEB_IN =
  /\b[a-z0-9-]{2,}\.(?:com|org|net|io|co|us|me|app|info|biz|pay|money|xyz|link|site|online)\b/i;
const PAY_IN =
  /\b(?:zelle|venmo|cash ?app|paypal|wire|routing|iban|swift|bitcoin|crypto|gift ?cards?|western union|moneygram)\b/i;
const sendsElsewhere = (words: string) =>
  hasPhoneNumber(words) ||
  PAY_IN.test(words) ||
  WEB_IN.test(words.replace(new RegExp(EMAIL_IN.source, "gi"), ""));

// What the person's own words may not carry in an email Jane signs. Their figures and what they
// say they did are theirs to state; advice, promises, links and requests for credentials aren't.
const NOT_UNDER_JANES_NAME: readonly GuardrailIssue[] = [
  "investment_advice",
  "tax_or_legal_advice",
  "guaranteed_outcome",
  "untrusted_link",
  "credential_request",
];

// The person answers a company's question; the agent sends it on and waits again.
export async function answerCompany(
  userId: string,
  actionId: string,
  answer: string,
  {
    client = defaultClient,
    now = new Date(),
    send: deliver = sendAgentMail,
    notify = sendStatusEmail,
  }: Options = {},
): Promise<void> {
  const text = answer.trim();
  if (!text) throw new AnswerError("Write your answer first.");
  if (text.length > MAX_ANSWER) throw new AnswerError(`Keep it under ${MAX_ANSWER} characters.`);
  const words = text.replace(/\s+/g, " ");
  const check = checkGuardrails(words, []);
  if (!check.ok && check.issues.some((issue) => NOT_UNDER_JANES_NAME.includes(issue))) {
    throw new AnswerError(
      "Jane can't send that under its name. Keep to what the company asked, with no links.",
    );
  }
  const action = await loadAction(userId, actionId, client);
  const first = action?.agentMessages[0];
  if (!action || !first || !canAgentWork(action) || action.status !== "waiting_on_user") {
    throw new AnswerError("Jane isn't waiting on an answer for this one.");
  }
  // The account's own email may go, and its digits aren't a number Jane would be passing on.
  const others = words.replaceAll(action.user.email, " ");
  if (LONG_NUMBER.test(others)) {
    throw new AnswerError(
      "Leave out card and account numbers. If they need the last 4 digits, give only those.",
    );
  }
  if (sendsElsewhere(others)) {
    throw new AnswerError(
      "Jane only passes on what the company asked about: no other addresses, phone numbers, links or payment details. If they need those, contact them yourself.",
    );
  }
  if (EMAIL_IN.test(others)) {
    throw new AnswerError(
      "Jane only passes on the email on your account. If they need another, contact them yourself.",
    );
  }
  if (!(await hit("agentAnswer", userId, { client, now })).ok) {
    throw new AnswerError("That's a lot of answers. Try again in an hour.");
  }
  // Asked again as it is about to go, like every email of the agent's (./send.ts): a case started
  // on the demo bank whose person has since linked real data must not write to a real company.
  if (!(await conciergeMode(userId, { client }))) {
    const told = `Jane didn't send your answer: your account has real data now, and Jane doesn't write to companies for it. Contact ${merchantOf(action)} yourself.`;
    await handOff(
      userId,
      action,
      "This account has real data now, and the agent doesn't act on it.",
      "real_account",
      { client, now, notify },
      { decision: realAccount("answer"), userTodo: told },
    );
    throw new AnswerError(told);
  }
  // One answer goes: two sent at once both saw the action waiting on the person.
  const given = await planSend(
    userId,
    action.id,
    {
      event: { type: "answer_given", at: now, channel: "owner" },
      decision: ownerAnswered(),
      send: "answer",
      inRequest: true,
    },
    { client, now },
  );
  if (!given) throw new AnswerError("Your answer is already on its way.");
  try {
    const result = await sendAnswer(
      userId,
      action,
      `From the account holder: ${words}`,
      given.payload.key,
      "owner",
      {
        client,
        now,
        notify,
        deliver,
      },
    );
    // Nothing went: the case moved on while the answer was being sent (the team took it, say).
    if (result !== "sent") {
      throw new AnswerError("This one has moved on, so your answer wasn't sent.");
    }
  } catch (error) {
    await advanceCase(
      userId,
      action.id,
      { type: "answer_released", at: now, channel: "owner" },
      {},
      client,
    );
    throw error;
  }
}

// The daily job: follow up (or hand off) every action whose follow-up is due, and settle
// cancellations whose wait for a missed charge is over.
export async function runAgentFollowUps({
  client = defaultClient,
  now = new Date(),
  userIds,
}: Options & OnlyPeople = {}): Promise<{
  checked: number;
  confirmed: number;
  charged: number;
  switched: number;
  handedOff: number;
}> {
  // A system job across users: ids only, and agentStep scopes each one.
  const due = await systemDb(WHY, client).action.findMany({
    where: {
      agentState: "waiting_reply",
      status: "in_progress",
      agentNextAt: { lte: now },
      ...ownedBy(userIds),
    },
    select: { id: true, userId: true },
    take: 200,
  });
  for (const action of due) {
    try {
      await agentStep(action.userId, action.id, { client, now });
    } catch (error) {
      log.error("Agent follow-up failed", { actionId: action.id, error: String(error) });
    }
  }
  const cancellations = await confirmCancellations({ client, now, userIds });
  const switches = await confirmSwitches({ client, now, userIds });
  // Spec step 105: insurance switches whose first payment went through.
  const insurance = await confirmInsuranceSwitches({ client, now, userIds });
  return {
    checked: due.length,
    ...cancellations,
    switched: switches.switched + insurance.switched,
    handedOff: switches.handedOff + insurance.handedOff,
  };
}

// Runs the agent's first steps right after a request, then the jobs they queued for the
// same actions (the simulated company's reply, in development). Anything that fails stays
// queued for the daily job.
export async function runAgentNow(
  jobIds: (string | undefined)[],
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<void> {
  const ids = jobIds.filter((id): id is string => Boolean(id));
  if (ids.length === 0) return;
  const jobs = await systemDb("The job queue works across people", client).job.findMany({
    where: { id: { in: ids } },
    select: { payload: true },
  });
  for (const id of ids) await runJob(id, { client });
  await runQueuedFor(
    jobs.map((j) => (j.payload as { actionId?: string }).actionId).filter(Boolean) as string[],
    { client },
  );
}

// Runs the agent jobs already queued for these actions (and nothing else).
export async function runQueuedFor(
  actionIds: string[],
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<void> {
  for (const actionId of new Set(actionIds)) {
    const queued = await systemDb("The job queue works across people", client).job.findMany({
      where: {
        status: "queued",
        kind: {
          in: [
            "agent_step",
            "agent_send",
            "agent_reply",
            "agent_simulated_reply",
            "voice_simulated_result",
          ],
        },
        payload: { path: ["actionId"], equals: actionId },
      },
      select: { id: true },
      orderBy: { runAt: "asc" },
    });
    for (const job of queued) await runJob(job.id, { client });
  }
}

// When a missed charge confirms a cancellation: the next charge's due date (from the last
// charge and how often it charged) plus a few days' grace.
export function confirmDate(evidence: unknown, cancelledOn: Date): Date {
  const facts = (evidence ?? {}) as { frequency?: unknown; charges?: unknown };
  const perYear =
    typeof facts.frequency === "string"
      ? (CHARGES_PER_YEAR as Record<string, number>)[facts.frequency]
      : undefined;
  const dates = (Array.isArray(facts.charges) ? facts.charges : [])
    .map((c) => (c as { date?: unknown }).date)
    .filter((d): d is string => typeof d === "string")
    .sort();
  const last = dates.at(-1);
  const due =
    perYear && last
      ? new Date(new Date(`${last}T00:00:00Z`).getTime() + Math.round(365 / perYear) * DAY_MS)
      : new Date(cancelledOn.getTime() + CANCEL_CONFIRM_DEFAULT_DAYS * DAY_MS);
  const from = due > cancelledOn ? due : cancelledOn;
  return new Date(from.getTime() + CANCEL_CONFIRM_GRACE_DAYS * DAY_MS);
}

// The person says they cancelled on the company's page. Jane waits for the next charge
// date to pass without a charge before calling it done.
export async function markSelfCancelled(
  userId: string,
  actionId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const action = await loadAction(userId, actionId, client);
  if (
    !action ||
    action.type !== "cancel_subscription" ||
    action.agentState !== "confirming" ||
    action.status !== "waiting_on_user" ||
    action.decision.choice !== "yes" ||
    action.decision.undoneAt !== null
  ) {
    throw new AnswerError("Jane isn't waiting on a cancellation for this one.");
  }
  const cancelledOn = dayStartUtc(now);
  const reported = await setStatus(
    userId,
    action,
    { type: "self_cancel_reported", channel: "owner" },
    {
      cancelledOn,
      confirmAfter: confirmDate(action.decision.finding.evidence, cancelledOn),
      userTodo: null,
    },
    { client, now, notify: sendStatusEmail },
  );
  if (!reported) throw new AnswerError("Jane isn't waiting on a cancellation for this one.");
  await note(
    userId,
    action.id,
    `You cancelled on ${isoDay(cancelledOn)}. Jane is watching for the next charge to make sure.`,
    client,
  );
  await track(userId, "self_cancel_reported", { action_type: action.type });
}

// Whether what Jane has for this person reaches close to today: a bank synced lately, or a statement
// or row from the last few days. Only then does seeing no charge mean anything.
async function dataReaches(userId: string, now: Date, client: PrismaClient): Promise<boolean> {
  const db = scopedFor(userId, client);
  const since = new Date(now.getTime() - CANCEL_DATA_FRESH_DAYS * DAY_MS);
  const [synced, rows] = await Promise.all([
    db.plaidItems.count({ where: { status: "active", lastSyncedAt: { gte: since } } }),
    db.transactions.count({ where: { date: { gte: since } } }),
  ]);
  return synced > 0 || rows > 0;
}

// Confirms (or questions) cancellations whose wait is over: no charge from the company
// since the person cancelled means done; a charge means it may not have gone through.
export async function confirmCancellations({
  client = defaultClient,
  now = new Date(),
  notify = sendStatusEmail,
  userIds,
}: Options & OnlyPeople = {}): Promise<{ confirmed: number; charged: number; reminded: number }> {
  // A system job across users: ids only, and everything after is scoped to the person.
  const due = await systemDb(WHY, client).action.findMany({
    where: {
      type: "cancel_subscription",
      agentState: "confirming",
      status: { in: ["in_progress", "waiting_on_user"] },
      confirmAfter: { lte: dayStartUtc(now) },
      ...ownedBy(userIds),
    },
    select: { id: true, userId: true },
    take: 200,
  });
  const counts = { confirmed: 0, charged: 0, reminded: 0 };
  for (const { id, userId } of due) {
    const action = await loadAction(userId, id, client);
    // Watched from the day they said they cancelled, or else from the day Jane gave them
    // the company's cancel page (spec step 61).
    const since = action?.cancelledOn ?? action?.startedAt;
    if (!action || !since || !action.company) continue;
    const want = normalizeMerchant(action.company)?.key;
    const charges = await scopedFor(userId, client).transactions.findMany({
      where: { amountCents: { gt: 0 }, date: { gt: dayStartUtc(since) } },
      select: { date: true, amountCents: true, description: true, merchantName: true },
      orderBy: { date: "desc" },
    });
    const after = charges.find((c) => {
      const got = normalizeMerchant(c.merchantName ?? c.description)?.key;
      return Boolean(want && got && (got === want || got.startsWith(`${want} `)));
    });
    if (!after && !(await dataReaches(userId, now, client))) {
      // No rows isn't no charge: signed out of the bank, or an old statement, shows nothing either.
      // Told "done", they'd stop checking while they're still charged. Looks again in a week.
      await scopedFor(userId, client).actions.updateMany({
        where: { id },
        data: { confirmAfter: new Date(now.getTime() + 7 * DAY_MS) },
      });
      const waited = cancelWatch("wait", {
        saidTheyCancelled: action.cancelledOn !== null,
        chargedOn: null,
      });
      await withCase(
        userId,
        id,
        async (tx, held) => {
          if (held) await recordDecision(tx, held, waited, { at: now });
        },
        client,
      ).catch((error) =>
        log.error("A decision wasn't recorded", { actionId: id, error: String(error) }),
      );
      continue;
    }
    if (!after) {
      const confirmed = await setStatus(
        userId,
        action,
        {
          type: "cancel_confirmed",
          by: action.cancelledOn ? "missed_charge" : "missed_charge_untold",
        },
        { confirmAfter: null, userTodo: null },
        { client, now, notify },
        {
          decision: cancelWatch("confirmed", {
            saidTheyCancelled: action.cancelledOn !== null,
            chargedOn: null,
          }),
        },
      );
      if (!confirmed) continue;
      await note(
        userId,
        id,
        action.cancelledOn
          ? `No charge from ${action.company} since you cancelled: done.`
          : `No charge from ${action.company} since Jane gave you their cancel page: cancelled.`,
        client,
      );
      await track(userId, "cancellation_confirmed", {
        by: action.cancelledOn ? "missed_charge" : "missed_charge_untold",
      });
      counts.confirmed += 1;
    } else if (action.cancelledOn) {
      const questioned = await setStatus(
        userId,
        action,
        { type: "cancel_charged", chargedOn: isoDay(after.date) },
        {
          handoffReason: `${action.company} charged again after the person cancelled on their page.`,
          confirmAfter: null,
          userTodo: `${action.company} charged you again on ${isoDay(after.date)} after you cancelled, so the cancellation may not have gone through. Check your account with them; our team will follow up too.`,
        },
        { client, now, notify },
        {
          decision: cancelWatch("charged_after_cancel", {
            saidTheyCancelled: true,
            chargedOn: isoDay(after.date),
          }),
        },
      );
      if (!questioned) continue;
      await note(
        userId,
        id,
        `${action.company} charged again on ${isoDay(after.date)} after you cancelled.`,
        client,
      );
      counts.charged += 1;
    } else {
      // Not cancelled yet: remind, and watch the next cycle.
      const evidence = (action.decision.finding.evidence ?? {}) as { frequency?: unknown };
      const confirmAfter = confirmDate(
        { frequency: evidence.frequency, charges: [{ date: isoDay(after.date) }] },
        dayStartUtc(now),
      );
      const reminded = await setStatus(
        userId,
        action,
        {
          type: "cancel_reminded",
          chargedOn: isoDay(after.date),
          confirmAfter: isoDay(confirmAfter),
        },
        {
          confirmAfter,
          userTodo: `${action.company} charged you on ${isoDay(after.date)}, so the subscription looks active. Cancel on their page to stop the next charge; Jane keeps watching.`,
        },
        { client, now, notify },
        {
          decision: cancelWatch("remind", {
            saidTheyCancelled: false,
            chargedOn: isoDay(after.date),
          }),
        },
      );
      if (!reminded) continue;
      await note(
        userId,
        id,
        `${action.company} charged on ${isoDay(after.date)}: still active, reminded you to cancel.`,
        client,
      );
      counts.reminded += 1;
    }
  }
  return counts;
}

// The job behind a missing support email: looks it up on the company's own site.
export async function lookUpSupportFor(
  userId: string,
  actionId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<void> {
  const action = await loadAction(userId, actionId, client);
  if (!action?.company) return;
  const { merchant: row } = await companyFacts(action.company, { client });
  if (row && !isTrialUser(userId)) {
    await findSupportContact(row.id, { client, claude: meteredClaude(userId) });
  }
}

// Once the team adds or confirms a merchant's support email, the agent picks up the
// actions it had passed on for lack of one. Returns how many.
export async function resumeForMerchant(
  merchantName: string,
  { client = defaultClient, now = new Date() }: Pick<Options, "client" | "now"> = {},
): Promise<number> {
  // A system lookup across people: ids only; each is then scoped.
  const waiting = await systemDb(WHY, client).action.findMany({
    where: {
      agentState: "handed_off",
      status: "queued",
      handoffReason: { startsWith: `${NO_SUPPORT_EMAIL} ${merchantName}.` },
    },
    select: { id: true, userId: true },
  });
  for (const { id, userId } of waiting) {
    const resumed = await advanceCase(
      userId,
      id,
      { type: "resumed", at: now },
      {
        data: { handoffReason: null, agentNextAt: now },
        jobs: [{ kind: "agent_step", payload: { userId, actionId: id } }],
      },
      client,
    );
    // Another save of the same merchant took it back already, and queued its step.
    if (!resumed) continue;
    await note(
      userId,
      id,
      `${merchantName}'s support email was added: Jane is taking it back.`,
      client,
    );
  }
  return waiting.length;
}

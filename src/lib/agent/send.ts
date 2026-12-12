import { AGENT_FOLLOW_UP_DAYS, AGENT_REQUESTS, AGENT_SIGNATURE } from "@/config/agent";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { sendStatusEmail } from "@/lib/action-emails";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import {
  detailGone,
  messagePassed,
  messageStopped,
  noLongerWanted,
  realAccount,
  sendGaveUp,
} from "@/lib/case/choices";
import type { Decision } from "@/lib/case/decisions";
import { draftAiPart } from "@/lib/case/draft-ai";
import type { CaseEvent, SendKind, Unstamped } from "@/lib/case/events";
import { advanceCase, moveCase, recordDecision, withCase, type CaseColumns } from "@/lib/case/log";
import { writeJob, type CaseJob } from "@/lib/case/outbox";
import { meteredClaude } from "@/lib/claude-budget";
import { conciergeMode, onSampleDataOnly } from "@/lib/concierge-mode";
import { DAY_MS } from "@/lib/dates";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { draftMessage, draftPayload } from "@/lib/drafts";
import { EmailSendError, sendTag } from "@/lib/email";
import { checkGuardrails } from "@/lib/guardrails";
import { holderName } from "@/lib/holder-name";
import type { JobAttempt, JobPayload } from "@/lib/jobs";
import { log } from "@/lib/log";
import { companyFacts } from "@/lib/merchants";
import { withPersonLock } from "@/lib/person-lock";
import { systemDb } from "@/lib/system-db";
import { isTrialUser } from "@/lib/trial-ids";
import {
  canAgentWork,
  fill,
  handOff,
  loadAction,
  merchantOf,
  note,
  record,
  setStatus,
  type LoadedAction,
  type NewMessage,
  type Options,
} from "./action";
import { composeAnswer, type KnownFacts } from "./auto-answer";
import { agentFromAddress, mailMode, replyAddress, sendAgentMail } from "./mail";
import { failedKey, markBeforeSending } from "./send-mark";
import { simulatedAddress } from "./simulated-company";
import { practiceSend } from "@/lib/practice/engine/send";
import { isPracticeUser } from "@/lib/practice/ids";

// The agent's emails, each sent once. Deciding to send is one transaction (the event, the case, and
// a job in the outbox); sending is the job. It carries a key of the action, the step and the
// attempt: whoever runs it, twice or two at once, one email goes. A runner lost between the
// provider taking the email and the case saying so is not trusted to have sent nothing: the try
// logs "about to send" first, and a retry that finds it asks (./send-mark.ts) before it sends.

export type StepResult = "sent" | "followed_up" | "handed_off" | "waiting" | "skipped";

export const AUTO_ANSWER_MARK = "From the account holder's records:";

// Where to write: the directory's support email (added by the team, never guessed), or a
// simulated company in development.
// Sample data never reaches a real company: the simulated one answers, as for a trial person.
export async function mailModeFor(userId: string, client: PrismaClient) {
  return (await onSampleDataOnly(userId, { client })) ? ("simulated" as const) : mailMode(userId);
}

export async function recipientFor(
  userId: string,
  action: LoadedAction,
  client: PrismaClient,
): Promise<string | null> {
  if (!action.company) return null;
  if ((await mailModeFor(userId, client)) === "simulated") return simulatedAddress(action.company);
  const { merchant: row } = await companyFacts(action.company, { client });
  return row?.supportEmail ?? null;
}

// The events that decide on an email: each attempt at a step is one of them.
const DECIDES = [
  "request_due",
  "follow_up_due",
  "reply_read",
  "answer_given",
  // A practice negotiation: a reply weighed, or the owner's yes.
  "offer_read",
  "offer_decided",
];

export type PlannedSend = {
  id: string;
  kind: "agent_send";
  payload: JobPayload & { key: string };
};

type Plan = {
  event: CaseEvent;
  // Why this email: the choice its event records.
  decision: Decision;
  send: SendKind;
  facts?: string[];
  // A practice case's email: what it says, as a code.
  practice?: string;
  data?: CaseColumns;
  where?: Prisma.ActionWhereInput;
  dedupeKey?: string;
  // The person's own answer is sent in their own request: its words are kept nowhere before it
  // leaves, and a job holds ids only. It gets a key, not a job.
  inRequest?: boolean;
};

// Decides on a send: the event, the case's change, the attempt's key and the job, all or nothing.
// Null when the case can't do it as it stands (another runner took it).
export function planSend(
  userId: string,
  actionId: string,
  { event, decision, send, facts, practice, data, where, dedupeKey, inRequest = false }: Plan,
  { client = defaultClient, now = new Date() }: Pick<Options, "client" | "now"> = {},
): Promise<PlannedSend | null> {
  return withCase(
    userId,
    actionId,
    async (tx, held) => {
      if (!held) return null;
      if (!(await moveCase(tx, held, event, { data, where, dedupeKey, decision }))) return null;
      const decided = await tx.caseEvent.findFirst({
        where: { actionId, userId },
        orderBy: { seq: "desc" },
        select: { stepId: true },
      });
      const step = decided?.stepId
        ? await tx.caseStep.findFirst({
            where: { id: decided.stepId, userId },
            select: { position: true },
          })
        : null;
      const attempt = await tx.caseEvent.count({
        where: { actionId, userId, stepId: decided?.stepId ?? null, type: { in: DECIDES } },
      });
      const key = `${actionId}:${step?.position ?? 0}:${attempt}`;
      const payload = {
        userId,
        actionId,
        key,
        send,
        ...(facts ? { facts } : {}),
        ...(practice ? { practice } : {}),
      };
      const id = inRequest
        ? ""
        : await writeJob(tx, userId, { kind: "agent_send", payload }, { now, held: true });
      return { id, kind: "agent_send" as const, payload };
    },
    client,
  );
}

// Whether an email is already on its way for this action: a send job waiting or running.
export async function pendingSend(actionId: string, client: PrismaClient): Promise<boolean> {
  const job = await systemDb("The job queue works across people", client).job.findFirst({
    where: {
      kind: "agent_send",
      status: { in: ["queued", "running"] },
      payload: { path: ["actionId"], equals: actionId },
    },
    select: { id: true },
  });
  return job !== null;
}

const sentKey = (key: string) => `sent:${key}`;

// Whether the case still calls for this email.
function wanted(send: SendKind, action: LoadedAction): boolean {
  if (!canAgentWork(action)) return false;
  switch (send) {
    case "request":
      return action.agentState === "working" && action.agentMessages.length === 0;
    case "follow_up":
      return (
        action.agentState === "waiting_reply" &&
        action.status === "in_progress" &&
        action.agentMessages.length > 0
      );
    case "answer":
      return action.agentState === "working" && action.agentMessages.length > 0;
    default:
      return unreachable(send);
  }
}

type Sending = Required<Pick<Options, "client" | "now" | "notify">> & {
  deliver: typeof sendAgentMail;
  lookup?: Options["lookup"];
};

// The errors a try has already logged as the provider's plain "no": the catch around it doesn't
// log a second one.
const logged = new WeakSet<object>();

// The job behind a planned send. Two at once wait for each other, and the second finds it sent.
export async function executeSend(
  payload: JobPayload,
  attempt: JobAttempt,
  {
    client = defaultClient,
    now = new Date(),
    send: deliver = sendAgentMail,
    notify = sendStatusEmail,
    lookup,
  }: Options = {},
): Promise<StepResult> {
  const { userId, actionId, key, send } = payload;
  if (!actionId || !key || !send) throw new Error("This job needs an actionId, a key and a send");
  const locked = await withPersonLock(
    `agent_send:${key}`,
    userId,
    async (): Promise<StepResult> => {
      if (
        await scopedFor(userId, client).caseEvents.count({ where: { dedupeKey: sentKey(key) } })
      ) {
        return "skipped";
      }
      const action = await loadAction(userId, actionId, client);
      if (!action) return "skipped";
      if (!wanted(send, action)) {
        await noteSkipped(userId, actionId, noLongerWanted(send), { client, now });
        return "skipped";
      }
      // Asked again at the moment of sending: an email decided for the demo bank and tried again
      // later mustn't reach a real company once the person has real data.
      if (!(await conciergeMode(userId, { client }))) {
        await handOff(
          userId,
          action,
          "This account has real data now, and the agent doesn't act on it.",
          "real_account",
          { client, now, notify },
          { decision: realAccount(send) },
        );
        return "handed_off";
      }
      const how = { client, now, notify, deliver, lookup };
      try {
        if (isPracticeUser(userId)) {
          // The send door: a practice case never reaches a provider, whatever the mode says.
          if ((await mailModeFor(userId, client)) !== "simulated") {
            throw new Error("A practice case can't send for real");
          }
          return await practiceSend(userId, action, key, payload.practice, { client, now, notify });
        }
        if (send === "request") return await sendRequest(userId, action, key, how);
        if (send === "follow_up") return await sendFollowUp(userId, action, key, how);
        return await sendOwnAnswer(userId, action, key, payload.facts ?? [], how);
      } catch (error) {
        if (attempt.attempts >= attempt.maxAttempts) {
          // Out of tries: someone has to know, or the case waits for nothing.
          await handOff(
            userId,
            action,
            `The email to ${merchantOf(action)} didn't send after ${attempt.attempts} tries.`,
            "send_failed",
            { client, now, notify },
            { decision: sendGaveUp(send, attempt.attempts, attempt.maxAttempts) },
          );
          return "handed_off";
        }
        if (!(typeof error === "object" && error !== null && logged.has(error))) {
          await advanceCase(
            userId,
            actionId,
            { type: "send_failed", at: now, channel: "email", send },
            {},
            client,
          );
        }
        throw error;
      }
    },
    { client, wait: true },
  );
  return locked.ran ? locked.value : "skipped";
}

// A choice not to send, which no event comes of. Never what stops the send path: a record that
// can't be written is logged.
async function noteSkipped(
  userId: string,
  actionId: string,
  decision: Decision,
  { client, now }: { client: PrismaClient; now: Date },
): Promise<void> {
  await withCase(
    userId,
    actionId,
    async (tx, held) => {
      if (held) await recordDecision(tx, held, decision, { at: now });
    },
    client,
  ).catch((error) => log.error("A decision wasn't recorded", { actionId, error: String(error) }));
}

type Delivered = { message: NewMessage; jobs: CaseJob[] };

// Delivers one email, or hands it to the simulated company: its answer is a job, written with the
// record of the email, and comes back through the same path a real reply takes. A real email is
// marked first (./send-mark.ts); the result is a string when nothing was sent and the case is not
// to be recorded as sent: it went to a person, or moved on while this was being decided.
async function deliverMail(
  userId: string,
  action: LoadedAction,
  mail: { to: string; subject: string; body: string },
  { key, send }: { key: string; send: SendKind },
  { client, now, notify, deliver, lookup }: Sending,
): Promise<Delivered | "handed_off" | "skipped"> {
  const real = (await mailModeFor(userId, client)) === "email";
  if (real) {
    const marked = await markBeforeSending(
      userId,
      action.id,
      { key, send, to: mail.to },
      { client, now, lookup },
    );
    if (marked.to === "skip") return "skipped";
    if (marked.to === "ask_a_person") {
      await handOff(
        userId,
        action,
        `An email to ${merchantOf(action)} may or may not have gone out, and the mail provider can't say. Check with them before sending it again.`,
        "send_unknown",
        { client, now, notify },
        { decision: marked.decision },
      );
      return "handed_off";
    }
    // "record": the provider has it. Its words are the retry's, as for any retry (the case keeps
    // what it would have sent), and nothing goes a second time.
    if (marked.to === "send") {
      try {
        await deliver({
          to: mail.to,
          subject: mail.subject,
          text: mail.body,
          replyTo: replyAddress(action.replyToken ?? ""),
          idempotencyKey: `agent:${key}`,
          tag: sendTag(key),
          userId,
        });
      } catch (error) {
        // The provider's plain "no" means nothing went: a retry is not in doubt. Anything else may
        // have gone, and the next try asks.
        if (!(error instanceof EmailSendError && error.maybeSent)) {
          await advanceCase(
            userId,
            action.id,
            { type: "send_failed", at: now, channel: "email", send },
            { dedupeKey: failedKey(key, marked.n) },
            client,
          );
          if (typeof error === "object" && error !== null) logged.add(error);
        }
        throw error;
      }
    }
  }
  return {
    message: { direction: "outbound", from: agentFromAddress(), ...mail },
    jobs: real ? [] : [{ kind: "agent_simulated_reply", payload: { userId, actionId: action.id } }],
  };
}

const audited = (userId: string, action: LoadedAction) =>
  logAudit(
    SYSTEM_ACTOR,
    "agent_message_sent",
    { type: "action", id: action.id },
    { user_id: userId, follow_up: action.agentMessages.length > 0 },
  );

const waitUntil = (now: Date) => new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);

// The first email to the company, drafted from the finding and checked before it goes.
async function sendRequest(
  userId: string,
  action: LoadedAction,
  key: string,
  how: Sending,
): Promise<StepResult> {
  const { client, now, notify } = how;
  const options = { client, now, notify };
  const finding = action.decision.finding;
  const chosen = (action.decision.options ?? {}) as Record<string, unknown>;
  const to = await recipientFor(userId, action, client);
  if (!to) throw new Error("The company's support address went away before the email was sent");
  // What the person picked on the plan, e.g. a downgrade instead of a cancel.
  const choice =
    action.type === "cancel_subscription"
      ? chosen.plan
      : action.type === "fight_price_increase"
        ? chosen.ask
        : undefined;
  const request =
    (typeof choice === "string" ? AGENT_REQUESTS[action.type]?.[choice] : null) ?? undefined;
  const asked = Date.now();
  const draft = await draftMessage(action.type, finding, {
    request,
    useClaude: !isTrialUser(userId),
    client: meteredClaude(userId),
  });
  const ai = draftAiPart(draft, Date.now() - asked);
  const prepared = draftPayload(action.type, finding, { request });
  if (!draft || !prepared || draft.draft.channel !== "email") {
    await handOff(
      userId,
      action,
      "This kind of request needs a call, not an email.",
      "not_email",
      options,
      { decision: messageStopped("not_email", { ai }) },
    );
    return "handed_off";
  }
  const subject = fill(draft.draft.subject, action) || `Request about ${merchantOf(action)}`;
  const body = `${fill(draft.draft.body, action)}\n\nReplies to this email reach us.\n${AGENT_SIGNATURE}`;
  const checked = checkGuardrails(`${subject}\n${body}`, prepared.allowedCents);
  if (!checked.ok) {
    await handOff(
      userId,
      action,
      "The message didn't pass Jane's checks; it needs a person.",
      "message_check",
      options,
      {
        decision: messageStopped("message_check", {
          facts: { draftedBy: draft.kind, failedChecks: checked.issues },
          ai,
        }),
      },
    );
    return "handed_off";
  }
  const delivered = await deliverMail(
    userId,
    action,
    { to, subject, body },
    { key, send: "request" },
    how,
  );
  if (typeof delivered === "string") return delivered;
  const { message, jobs } = delivered;
  await setStatus(
    userId,
    action,
    (messageId) => ({ type: "request_sent", channel: "email", messageId }),
    { agentNextAt: waitUntil(now), userTodo: null },
    options,
    {
      message,
      left: true,
      dedupeKey: sentKey(key),
      jobs,
      decision: messagePassed({ facts: { draftedBy: draft.kind, channel: "email" }, ai }),
    },
  );
  await audited(userId, action);
  await track(userId, "agent_message_sent", { action_type: action.type, source: draft.kind });
  return "sent";
}

const replySubject = (subject: string) => (subject.startsWith("Re: ") ? subject : `Re: ${subject}`);

async function sendFollowUp(
  userId: string,
  action: LoadedAction,
  key: string,
  how: Sending,
): Promise<StepResult> {
  const { client, now } = how;
  const first = action.agentMessages[0]!;
  const quoted = first.body
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const delivered = await deliverMail(
    userId,
    action,
    {
      to: first.toAddress,
      subject: replySubject(first.subject),
      body: `Hello again,\n\nFollowing up on my message below. Could you let us know where this stands?\n\nThank you.\n${AGENT_SIGNATURE}\n\n${quoted}`,
    },
    { key, send: "follow_up" },
    how,
  );
  if (typeof delivered === "string") return delivered;
  const { message, jobs } = delivered;
  await record(userId, action.id, message, null, client, {
    event: (messageId) => ({ type: "follow_up_sent", at: now, channel: "email", messageId }),
    dedupeKey: sentKey(key),
    jobs,
  });
  await audited(userId, action);
  return "followed_up";
}

// Sends an answer to the company's question and waits for their reply again.
export async function sendAnswer(
  userId: string,
  action: LoadedAction,
  answer: string,
  key: string,
  by: "jane" | "owner",
  how: Sending,
): Promise<"sent" | "handed_off" | "skipped"> {
  const { client, now, notify } = how;
  const first = action.agentMessages[0]!;
  const delivered = await deliverMail(
    userId,
    action,
    {
      to: first.toAddress,
      subject: replySubject(first.subject),
      body: `Hello,\n\nThank you. ${answer}\n\nCould you go ahead with the request?\n\n${AGENT_SIGNATURE}`,
    },
    { key, send: "answer" },
    how,
  );
  if (typeof delivered === "string") return delivered;
  const { message, jobs } = delivered;
  await setStatus(
    userId,
    action,
    (messageId): Unstamped<"answer_sent"> => ({
      type: "answer_sent",
      channel: "email",
      messageId,
      by,
    }),
    { userTodo: null, agentNextAt: waitUntil(now) },
    { client, now, notify },
    { message, left: true, dedupeKey: sentKey(key), jobs },
  );
  await audited(userId, action);
  return "sent";
}

// The answer Jane writes itself, from the person's own data and the facts the company asked for.
async function sendOwnAnswer(
  userId: string,
  action: LoadedAction,
  key: string,
  facts: string[],
  how: Sending,
): Promise<StepResult> {
  const { client, now, notify } = how;
  const answer = composeAnswer(
    facts as Parameters<typeof composeAnswer>[0],
    await knownFacts(userId, action, client),
  );
  if (!answer) {
    await handOff(
      userId,
      action,
      "The company asked for a detail Jane no longer has.",
      "cannot_answer",
      { client, now, notify },
      { decision: detailGone(facts) },
    );
    return "handed_off";
  }
  const result = await sendAnswer(
    userId,
    action,
    `${AUTO_ANSWER_MARK} ${answer}`,
    key,
    "jane",
    how,
  );
  if (result !== "sent") return result;
  await note(userId, action.id, `Answered ${merchantOf(action)}'s question: ${answer}`, client);
  await track(userId, "agent_answered_itself", { action_type: action.type });
  return "sent";
}

// What Jane knows that a company may ask about: the card's last 4 digits (from the
// account the charge was on), the account email and name, and the charges themselves.
export async function knownFacts(
  userId: string,
  action: LoadedAction,
  client: PrismaClient,
): Promise<KnownFacts> {
  const evidence = (action.decision.finding.evidence ?? {}) as {
    accountId?: unknown;
    charges?: unknown;
  };
  const charges = (Array.isArray(evidence.charges) ? evidence.charges : [])
    .map((c) => c as { date?: unknown; amountCents?: unknown; accountId?: unknown })
    .filter((c) => typeof c.date === "string" && typeof c.amountCents === "number");
  const accountId =
    typeof evidence.accountId === "string"
      ? evidence.accountId
      : (charges.find((c) => typeof c.accountId === "string")?.accountId as string | undefined);
  const account = accountId
    ? await scopedFor(userId, client).accounts.findFirst({
        where: { id: accountId },
        select: { mask: true },
      })
    : null;
  return {
    cardLast4: account?.mask ?? null,
    email: action.user.email,
    name: holderName(action.user.name),
    charges: charges.map((c) => ({ date: c.date as string, amountCents: c.amountCents as number })),
  };
}

function unreachable(value: never): never {
  throw new Error(`Unhandled send: ${String(value)}`);
}

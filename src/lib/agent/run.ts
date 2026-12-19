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
import { JOB_STUCK_MINUTES } from "@/config/jobs";
import { normalizeMerchant } from "@/data-sources/merchant";
import type { ActionType, DecisionSource, PrismaClient } from "@/generated/prisma/client";
import { sendStatusEmail } from "@/lib/action-emails";
import { EmailSendError } from "@/lib/email";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { draftMessage, draftPayload } from "@/lib/drafts";
import { checkGuardrails, type GuardrailIssue } from "@/lib/guardrails";
import { hit } from "@/lib/rate-limit";
import { enqueueJob, runJob } from "@/lib/jobs";
import { cancelsFromOwnAccountOnly, companyFacts } from "@/lib/merchants";
import {
  agentFromAddress,
  fromTheCompany,
  mailMode,
  replyAddress,
  sendAgentMail,
  tokenFromAddress,
} from "./mail";
import { readReply, readReplyByRules } from "./read-reply";
import { findSupportContact } from "./find-contact";
import { composeAnswer, whatIsAsked, type KnownFacts } from "./auto-answer";
import { simulatedAddress } from "./simulated-company";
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
  handOffNote,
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
  const claim = await scopedFor(userId, client).actions.updateMany({
    where: { id: actionId, agentState: null },
    data: {
      agentState: "working",
      agentNextAt: startAt,
      replyToken: randomBytes(16).toString("hex"),
    },
  });
  if (once && claim.count === 0) throw new AgentAlreadyStarted();
  try {
    return await enqueueJob("agent_step", { userId, actionId }, { client, now, runAt: startAt });
  } catch (error) {
    // No job was queued: give the action back, so a retry can start it (the resume lookup
    // finds an action whose agent never started).
    if (claim.count > 0) {
      await scopedFor(userId, client).actions.updateMany({
        where: { id: actionId, agentState: "working" },
        data: { agentState: null, agentNextAt: null, replyToken: null },
      });
    }
    throw error;
  }
}

export class AgentAlreadyStarted extends Error {
  constructor() {
    super("That action has already been started.");
  }
}

// Where to write: the directory's support email (added by the team, never guessed), or a
// simulated company in development.
// Sample data never reaches a real company: the simulated one answers, as for a trial person.
async function mailModeFor(userId: string, client: PrismaClient) {
  return (await onSampleDataOnly(userId, { client })) ? ("simulated" as const) : mailMode(userId);
}

async function recipientFor(
  userId: string,
  action: LoadedAction,
  client: PrismaClient,
): Promise<string | null> {
  if (!action.company) return null;
  if ((await mailModeFor(userId, client)) === "simulated") return simulatedAddress(action.company);
  const { merchant: row } = await companyFacts(action.company, { client });
  return row?.supportEmail ?? null;
}

async function send(
  userId: string,
  action: LoadedAction,
  mail: { to: string; subject: string; body: string },
  {
    client,
    send: deliver,
    onHandOver = () => {},
  }: { client: PrismaClient; send: typeof sendAgentMail; onHandOver?: (how: HandOver) => void },
) {
  const replyTo = replyAddress(action.replyToken ?? "");
  const simulated = (await mailModeFor(userId, client)) !== "email";
  if (!simulated) {
    // `onHandOver`: from here the email went, or may have, so it must not be sent again. Only an
    // EmailSendError that says it certainly didn't go (a refusal, the kill switch, missing settings)
    // gives the claim back; any other error, unclassified ones included, counts as maybe sent.
    try {
      await deliver({ to: mail.to, subject: mail.subject, text: mail.body, replyTo });
    } catch (error) {
      if (!(error instanceof EmailSendError) || error.maybeSent) onHandOver("email");
      throw error;
    }
    onHandOver("email");
  } else {
    // The simulated company answers through the same path a real reply takes.
    await enqueueJob("agent_simulated_reply", { userId, actionId: action.id }, { client });
  }
  await record(
    userId,
    action.id,
    { direction: "outbound", from: agentFromAddress(), ...mail },
    null,
    client,
  );
  // The simulated company reaches no one, so only a message already on the timeline is kept.
  if (simulated) onHandOver("simulated");
  await logAudit(
    SYSTEM_ACTOR,
    "agent_message_sent",
    { type: "action", id: action.id },
    {
      user_id: userId,
      follow_up: action.agentMessages.length > 0,
    },
  );
}

type HandOver = "email" | "simulated";

export type StepResult = "sent" | "followed_up" | "handed_off" | "waiting" | "skipped";

// Takes the next email for this job, or reports that another took it: two agent_step jobs for one
// action (a job run again, or run while another is out) both read it before either wrote, and both
// sent. Returns what the claim set (`held`) and how to give it back if the email doesn't go. The
// give-back only undoes this claim: once another run has moved the action on, it changes nothing.
async function claimStep(
  userId: string,
  action: LoadedAction,
  data: {
    agentNextAt: Date;
    agentFollowUps?: { increment: number };
    agentState?: "waiting_reply";
    status?: "in_progress";
    startedAt?: Date;
  },
  client: PrismaClient,
): Promise<Claim | null> {
  const db = scopedFor(userId, client);
  const before = {
    agentState: action.agentState,
    agentNextAt: action.agentNextAt,
    agentFollowUps: action.agentFollowUps,
  };
  const { count } = await db.actions.updateMany({ where: { id: action.id, ...before }, data });
  if (count === 0) return null;
  const held: Held = {
    agentState: data.agentState ?? action.agentState,
    agentNextAt: data.agentNextAt,
    agentFollowUps: action.agentFollowUps + (data.agentFollowUps?.increment ?? 0),
  };
  return {
    held,
    giveBack: () => db.actions.updateMany({ where: { id: action.id, ...held }, data: before }),
  };
}

type Held = Pick<LoadedAction, "agentState" | "agentNextAt" | "agentFollowUps">;
type Claim = { held: Held; giveBack: () => Promise<unknown> };

// Hands the request to a person only while `held` still describes it: a reply that closed it, a
// team member who took it, or another run's claim meanwhile isn't undone, and only `movedOn` (if
// any) goes on the timeline. A run that meets a hand-off another run already made for the same
// reason writes nothing.
async function handOffIfHeld(
  userId: string,
  action: LoadedAction,
  held: Held,
  reason: string,
  movedOn: string | null,
  options: Required<Pick<Options, "client" | "now" | "notify">>,
): Promise<StepResult> {
  const db = scopedFor(userId, options.client);
  const { count } = await db.actions.updateMany({
    where: { id: action.id, ...held },
    data: { agentState: "handed_off", handoffReason: reason, agentNextAt: null, status: "queued" },
  });
  if (count > 0) {
    try {
      await handOff(userId, action, reason, options);
    } catch (error) {
      // It's already with the team (the write above); the timeline still says why, once.
      log.error("Agent hand-off records failed", { actionId: action.id, error: String(error) });
      const words = handOffNote(userId, reason);
      const written = await db.agentMessages
        .count({ where: { actionId: action.id, direction: "note", body: words } })
        .catch(() => 0);
      if (written === 0)
        await note(userId, action.id, words, options.client).catch(() => undefined);
    }
    return "handed_off";
  }
  const current = await db.actions.findFirst({
    where: { id: action.id },
    select: { agentState: true, handoffReason: true },
  });
  if (movedOn && !(current?.agentState === "handed_off" && current.handoffReason === reason)) {
    await note(userId, action.id, movedOn, options.client);
  }
  return "skipped";
}

// Runs a claimed send. Until the email went or may have gone, a failure gives the claim back, so a
// retry sends it (the simulated company reaches no one, so it always retries). After, a failure
// passes the request to a person instead, because sending twice is worse than a person checking.
async function sendClaimed(
  userId: string,
  action: LoadedAction,
  { held, giveBack }: Claim,
  options: Required<Pick<Options, "client" | "now" | "notify">>,
  work: (onHandOver: (how: HandOver) => void) => Promise<StepResult>,
): Promise<StepResult> {
  let handedOver = null as HandOver | null;
  try {
    return await work((how) => {
      handedOver = how;
    });
  } catch (error) {
    if (!handedOver) {
      await giveBack();
      throw error;
    }
    log.error("Agent step failed after its email, passed to the team", {
      actionId: action.id,
      error: String(error),
    });
    const company = merchantOf(action);
    return handedOver === "email"
      ? handOffIfHeld(userId, action, held, MAY_HAVE_GONE(company), MOVED_ON(company), options)
      : handOffIfHeld(
          userId,
          action,
          held,
          SAMPLE_FAILED(company),
          SAMPLE_FAILED(company),
          options,
        );
  }
}

const MAY_HAVE_GONE = (company: string) =>
  `Jane may already have emailed ${company}. Our team will check, so nothing is sent twice.`;
// The request had moved on (a reply closed it, or the team took it), so nobody is asked to check.
const MOVED_ON = (company: string) =>
  `Jane's last email to ${company} may or may not have gone. The request had already moved on, so nothing more is sent.`;
// Sample mode: the message went to the simulated company, never a real one.
const SAMPLE_FAILED = (company: string) =>
  `Jane wrote to the sample ${company}, then hit a problem saving it.`;

// One step: the first email, a follow-up when one is due, or a hand-off.
export async function agentStep(
  userId: string,
  actionId: string,
  {
    client = defaultClient,
    now = new Date(),
    send: deliver = sendAgentMail,
    notify = sendStatusEmail,
  }: Options = {},
): Promise<StepResult> {
  const action = await loadAction(userId, actionId, client);
  if (!action || !canAgentWork(action)) return "skipped";
  const options = { client, now, notify };
  // What this run read: every hand-off below lands only while it's still so, so a run on an older
  // read never overwrites another run's claim.
  const loaded: Held = {
    agentState: action.agentState,
    agentNextAt: action.agentNextAt,
    agentFollowUps: action.agentFollowUps,
  };
  // A first email's claim (see below), before anything else can hand the request off or wait: a run
  // still in the lease is sending; past it, the run ended without saying whether the email went, so
  // a person checks (the simulated company reaches no one, so there it's simply tried again). The
  // lease is the job runner's stuck time: it never runs a job again before the run it gave up on has
  // ended. If no job is left to come back, runAgentFollowUps finds the claim once the lease is over.
  // A call records its outbound row before waiting_reply, with no agentNextAt, so it never matches.
  if (
    action.agentMessages.length === 0 &&
    action.agentState === "waiting_reply" &&
    action.agentNextAt &&
    !isCallAction(action.type)
  ) {
    if (action.agentNextAt > now) return "waiting";
    // Judged by the mail mode now, and retried in this same run, so the decision and the send see
    // one mode: a demo-bank claim whose person linked a real bank since goes to a person.
    if ((await mailModeFor(userId, client)) === "simulated") {
      const { count } = await scopedFor(userId, client).actions.updateMany({
        where: { id: action.id, ...loaded },
        data: { agentState: "working", agentNextAt: now },
      });
      return count > 0
        ? agentStep(userId, actionId, { client, now, send: deliver, notify })
        : "waiting";
    }
    const company = merchantOf(action);
    return handOffIfHeld(
      userId,
      action,
      loaded,
      MAY_HAVE_GONE(company),
      MOVED_ON(company),
      options,
    );
  }
  // Someone who now has real data: what was started for the demo bank mustn't go to a real company.
  if (!(await conciergeMode(userId, { client }))) {
    return handOffIfHeld(
      userId,
      action,
      loaded,
      "This account has real data now, and the agent doesn't act on it.",
      null,
      options,
    );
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
    return handOffIfHeld(
      userId,
      action,
      loaded,
      "Email for the agent isn't set up yet.",
      null,
      options,
    );
  }
  if (!action.company) {
    return handOffIfHeld(
      userId,
      action,
      loaded,
      action.type === "recover_bank_fees"
        ? "We don't know which bank holds this account (it was imported from a file). Contact the bank by hand, or link the account so Jane knows."
        : "This request covers more than one company; a person needs to pick which one.",
      null,
      options,
    );
  }
  const chosen = (action.decision.options ?? {}) as Record<string, unknown>;
  if (action.type === "request_refund" && chosen.method === "dispute") {
    return handOffIfHeld(
      userId,
      action,
      loaded,
      "The person chose to dispute this with their card; that goes to the card company, not the merchant.",
      null,
      options,
    );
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
      // Only while this run's read still holds (as for the hand-offs).
      const { count } = await scopedFor(userId, client).actions.updateMany({
        where: { id: action.id, ...loaded },
        data: { agentState: "confirming", agentNextAt: null },
      });
      if (count === 0) return "skipped";
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          agentState: "confirming",
          agentNextAt: null,
          selfServiceUrl: row.cancelUrl,
          // Jane watches for the next charge from now, whether or not the person says
          // they've cancelled (spec step 61).
          confirmAfter: confirmDate(action.decision.finding.evidence, dayStartUtc(now)),
          userTodo: `${action.company} only cancels from your own account. Open their cancel page and cancel. Jane watches for the next charge, so you don't need to tell Jane (you can tap "I've cancelled" if you like).`,
        },
        options,
      );
      await note(userId, action.id, `Asked you to cancel on ${action.company}'s own page.`, client);
      return "waiting";
    }
  }
  const to = await recipientFor(userId, action, client);
  if (!to) {
    const result = await handOffIfHeld(
      userId,
      action,
      loaded,
      `${NO_SUPPORT_EMAIL} ${merchantOf(action)}. Add or confirm one on /admin/merchants and the agent takes it from there, or contact them by hand.`,
      null,
      options,
    );
    // Jane looks for one on the company's own site, for the team to confirm (step 64).
    if (result === "handed_off") {
      await enqueueJob("find_support_contact", { userId, actionId: action.id }, { client, now });
    }
    return result;
  }

  const first = action.agentMessages[0];
  const next = new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);
  if (!first) {
    // The claim moves the action to waiting_reply before the email goes, with a short lease, so a
    // second run meeting it doesn't write too (checked at the top of this step).
    const lease = new Date(now.getTime() + JOB_STUCK_MINUTES * 60_000);
    const claim = await claimStep(
      userId,
      action,
      { agentState: "waiting_reply", agentNextAt: lease },
      client,
    );
    if (!claim) return "waiting";
    return sendClaimed(userId, action, claim, options, (onHandOver) =>
      firstEmail(userId, action, to, chosen, {
        client,
        now,
        deliver,
        options,
        onHandOver,
        lease,
      }),
    );
  }

  // Already written: follow up if nothing came back in time, then pass it on.
  if (action.agentState !== "waiting_reply") return "waiting";
  if (action.agentNextAt && action.agentNextAt > now) return "waiting";
  if (action.agentFollowUps >= AGENT_MAX_FOLLOW_UPS) {
    return handOffIfHeld(
      userId,
      action,
      loaded,
      `No reply from ${merchantOf(action)} after ${AGENT_MAX_FOLLOW_UPS} follow-ups.`,
      null,
      options,
    );
  }
  // A first email whose run ended before its own update is still "queued": the follow-up puts it
  // where the sweep and the follow-up limit see it (a give-back leaves that, as it's true).
  const claim = await claimStep(
    userId,
    action,
    {
      agentNextAt: next,
      agentFollowUps: { increment: 1 },
      ...(action.status === "queued"
        ? { status: "in_progress" as const, startedAt: action.startedAt ?? now }
        : {}),
    },
    client,
  );
  if (!claim) return "waiting";
  const quoted = first.body
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return sendClaimed(userId, action, claim, options, async (onHandOver) => {
    await send(
      userId,
      action,
      {
        to: first.toAddress,
        subject: first.subject.startsWith("Re: ") ? first.subject : `Re: ${first.subject}`,
        body: `Hello again,\n\nFollowing up on my message below. Could you let us know where this stands?\n\nThank you.\n${AGENT_SIGNATURE}\n\n${quoted}`,
      },
      { client, send: deliver, onHandOver },
    );
    return "followed_up";
  });
}

// The first email to the company, drafted from the finding and checked before it goes.
async function firstEmail(
  userId: string,
  action: LoadedAction,
  to: string,
  chosen: Record<string, unknown>,
  {
    client,
    now,
    deliver,
    options,
    onHandOver,
    lease,
  }: {
    client: PrismaClient;
    now: Date;
    deliver: typeof sendAgentMail;
    options: Required<Pick<Options, "client" | "now" | "notify">>;
    onHandOver: (how: HandOver) => void;
    lease: Date;
  },
): Promise<StepResult> {
  const finding = action.decision.finding;
  // What the person picked on the plan, e.g. a downgrade instead of a cancel.
  const choice =
    action.type === "cancel_subscription"
      ? chosen.plan
      : action.type === "fight_price_increase"
        ? chosen.ask
        : undefined;
  const request =
    (typeof choice === "string" ? AGENT_REQUESTS[action.type]?.[choice] : null) ?? undefined;
  const draft = await draftMessage(action.type, finding, {
    request,
    useClaude: !isTrialUser(userId),
    client: meteredClaude(userId),
  });
  const prepared = draftPayload(action.type, finding, { request });
  if (!draft || !prepared || draft.draft.channel !== "email") {
    await handOff(userId, action, "This kind of request needs a call, not an email.", options);
    return "handed_off";
  }
  const subject = fill(draft.draft.subject, action) || `Request about ${merchantOf(action)}`;
  const body = `${fill(draft.draft.body, action)}\n\nReplies to this email reach us.\n${AGENT_SIGNATURE}`;
  if (!checkGuardrails(`${subject}\n${body}`, prepared.allowedCents).ok) {
    await handOff(
      userId,
      action,
      "The message didn't pass Jane's checks; it needs a person.",
      options,
    );
    return "handed_off";
  }
  await send(userId, action, { to, subject, body }, { client, send: deliver, onHandOver });
  const nextAt = new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);
  // Only while the claim still holds: a reply acted on meanwhile, or the team, moved it on.
  const { count } = await scopedFor(userId, client).actions.updateMany({
    where: { id: action.id, agentState: "waiting_reply", agentNextAt: lease },
    data: { agentNextAt: nextAt, status: "in_progress", startedAt: action.startedAt ?? now },
  });
  if (count > 0) {
    // The email went and is saved, and the action says so: what's left (the finding's status, the
    // person's email) failing is logged, never a reason to pass the request on.
    try {
      await setStatus(
        userId,
        action,
        "in_progress",
        { agentState: "waiting_reply", agentNextAt: nextAt, userTodo: null },
        options,
      );
    } catch (error) {
      log.error("Agent status update after a sent email failed", {
        actionId: action.id,
        error: String(error),
      });
    }
  }
  // The email is on the timeline: a failed analytics row mustn't count as a failed send.
  try {
    await track(userId, "agent_message_sent", { action_type: action.type, source: draft.kind });
  } catch (error) {
    log.error("Agent analytics failed", { actionId: action.id, error: String(error) });
  }
  return "sent";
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
  if (
    mail.verified !== true ||
    !fromTheCompany(mail.from, sentTo) ||
    !canAgentWork(action) ||
    action.agentState !== "waiting_reply"
  ) {
    await record(userId, action.id, inbound, null, client);
    return "kept";
  }
  // One reply at a time: two at once both saw "waiting".
  const { count: claimed } = await scopedFor(userId, client).actions.updateMany({
    where: { id: action.id, agentState: "waiting_reply" },
    data: { agentState: "working" },
  });
  if (claimed === 0) {
    await record(userId, action.id, inbound, null, client);
    return "kept";
  }
  try {
    return await actOnReply(userId, action, mail, inbound, { client, now, read, notify, deliver });
  } catch (error) {
    // Waiting again, so the reply can be tried again rather than left half done.
    await scopedFor(userId, client).actions.updateMany({
      where: { id: action.id, agentState: "working" },
      data: { agentState: "waiting_reply" },
    });
    throw error;
  }
}

async function actOnReply(
  userId: string,
  action: LoadedAction,
  mail: { from: string; subject: string; body: string; verified?: boolean },
  inbound: Parameters<typeof record>[2],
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
): Promise<"acted"> {
  // A sample person's simulated company is read by the rules: it can't cost anything.
  const reading = isTrialUser(userId)
    ? readReplyByRules(mail.body.slice(0, AGENT_MAX_BODY))
    : await read(
        { subject: mail.subject, body: mail.body.slice(0, AGENT_MAX_BODY) },
        { client: meteredClaude(userId) },
      );
  await record(userId, action.id, inbound, reading, client);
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
  switch (reading.outcome) {
    case "done":
      await setStatus(
        userId,
        action,
        "done",
        { agentState: "finished", agentNextAt: null, userTodo: null },
        options,
      );
      await track(userId, "agent_action_done", { action_type: action.type });
      break;
    case "needs_info": {
      const question = reading.question ?? reading.summary;
      // The email itself too: its text can steer how Claude words the question.
      const asked = whatIsAsked(`${question}\n${mail.body.slice(0, AGENT_MAX_BODY)}`);
      if (asked.kind === "never") {
        // Jane never gives these out; a request for them by email is unusual.
        await setStatus(
          userId,
          action,
          "waiting_on_user",
          {
            agentState: "handed_off",
            handoffReason: "The company asked for something Jane never shares.",
            agentNextAt: null,
            userTodo: `${merchant} asked: ${question} Jane never shares that, and it's unusual to ask by email. Don't reply with it; if you think it's genuine, contact ${merchant} yourself. Our team will follow up.`,
          },
          options,
        );
        await note(userId, action.id, `${merchant} asked for something Jane never shares.`, client);
        break;
      }
      // Answered from the person's own data when Jane knows everything asked.
      const answer =
        asked.kind === "facts"
          ? composeAnswer(asked.facts, await knownFacts(userId, action, client))
          : null;
      // Each answer sends some of the person's details, so only a few before they're asked.
      const answeredBefore = action.agentMessages.filter((m) =>
        m.body.includes(AUTO_ANSWER_MARK),
      ).length;
      if (answer && answeredBefore < AGENT_MAX_AUTO_ANSWERS) {
        await replyToCompany(userId, action, `${AUTO_ANSWER_MARK} ${answer}`, {
          client,
          now,
          deliver,
        });
        await note(userId, action.id, `Answered ${merchant}'s question: ${answer}`, client);
        await track(userId, "agent_answered_itself", { action_type: action.type });
        break;
      }
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          agentState: "waiting_reply",
          agentNextAt: null,
          userTodo: `${merchant} asked: ${question} Answer on your actions page and Jane will reply.`,
        },
        options,
      );
      break;
    }
    case "needs_person":
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          agentState: "handed_off",
          handoffReason: "The company wants to hear from the account holder directly.",
          agentNextAt: null,
          userTodo: `${merchant} wants to hear from you directly: ${reading.summary}`,
        },
        options,
      );
      break;
    case "refused":
      await handOff(
        userId,
        action,
        `${merchant} said no by email: "${reading.summary}" A call may still work.`,
        options,
      );
      break;
    default:
      await handOff(userId, action, "The company's reply needs a person to read it.", options);
  }
  return "acted";
}

const AUTO_ANSWER_MARK = "From the account holder's records:";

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
  { client = defaultClient, now = new Date(), send: deliver = sendAgentMail }: Options = {},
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
  // One answer goes: two sent at once both saw the action waiting on the person.
  const { count } = await scopedFor(userId, client).actions.updateMany({
    where: { id: action.id, status: "waiting_on_user" },
    data: { status: "in_progress" },
  });
  if (count === 0) throw new AnswerError("Your answer is already on its way.");
  try {
    await replyToCompany(userId, action, `From the account holder: ${words}`, {
      client,
      now,
      deliver,
    });
  } catch (error) {
    await scopedFor(userId, client).actions.updateMany({
      where: { id: action.id, status: "in_progress" },
      data: { status: "waiting_on_user" },
    });
    throw error;
  }
}

// Sends an answer to the company's question and waits for their reply again.
async function replyToCompany(
  userId: string,
  action: LoadedAction,
  answer: string,
  { client, now, deliver }: { client: PrismaClient; now: Date; deliver: typeof sendAgentMail },
) {
  const first = action.agentMessages[0];
  await send(
    userId,
    action,
    {
      to: first.toAddress,
      subject: first.subject.startsWith("Re: ") ? first.subject : `Re: ${first.subject}`,
      body: `Hello,\n\nThank you. ${answer}\n\nCould you go ahead with the request?\n\n${AGENT_SIGNATURE}`,
    },
    { client, send: deliver },
  );
  await setStatus(
    userId,
    action,
    "in_progress",
    {
      agentState: "waiting_reply",
      userTodo: null,
      agentNextAt: new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS),
    },
    { client, now, notify: sendStatusEmail },
  );
}

// What Jane knows that a company may ask about: the card's last 4 digits (from the
// account the charge was on), the account email and name, and the charges themselves.
async function knownFacts(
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
      agentNextAt: { lte: now },
      // Due a follow-up, or a first email whose run ended mid-send (its step hands it off).
      OR: [{ status: "in_progress" }, { agentMessages: { none: { direction: "outbound" } } }],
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
        kind: { in: ["agent_step", "agent_simulated_reply", "voice_simulated_result"] },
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
  await setStatus(
    userId,
    action,
    "in_progress",
    {
      cancelledOn,
      confirmAfter: confirmDate(action.decision.finding.evidence, cancelledOn),
      userTodo: null,
    },
    { client, now, notify: sendStatusEmail },
  );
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
      continue;
    }
    if (!after) {
      await setStatus(
        userId,
        action,
        "done",
        { agentState: "finished", confirmAfter: null, userTodo: null },
        { client, now, notify },
      );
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
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          agentState: "handed_off",
          handoffReason: `${action.company} charged again after the person cancelled on their page.`,
          confirmAfter: null,
          userTodo: `${action.company} charged you again on ${isoDay(after.date)} after you cancelled, so the cancellation may not have gone through. Check your account with them; our team will follow up too.`,
        },
        { client, now, notify },
      );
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
      await setStatus(
        userId,
        action,
        "waiting_on_user",
        {
          confirmAfter: confirmDate(
            { frequency: evidence.frequency, charges: [{ date: isoDay(after.date) }] },
            dayStartUtc(now),
          ),
          userTodo: `${action.company} charged you on ${isoDay(after.date)}, so the subscription looks active. Cancel on their page to stop the next charge; Jane keeps watching.`,
        },
        { client, now, notify },
      );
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
    const { count } = await scopedFor(userId, client).actions.updateMany({
      where: { id, agentState: "handed_off" },
      data: { agentState: "working", handoffReason: null, agentNextAt: now },
    });
    // Another save of the same merchant took it back already, and queued its step.
    if (count === 0) continue;
    await note(
      userId,
      id,
      `${merchantName}'s support email was added: Jane is taking it back.`,
      client,
    );
    await enqueueJob("agent_step", { userId, actionId: id }, { client, now });
  }
  return waiting.length;
}

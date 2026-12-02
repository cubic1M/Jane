import type {
  DecisionChoice,
  DecisionSource,
  FindingStatus,
  FindingType,
  Prisma,
  PrismaClient,
} from "@/generated/prisma/client";
import { LLM_SUBSCRIPTION_MAX_CONFIDENCE } from "@/config/detection";
import { PICK_UNDO_HOURS } from "@/config/rules";
import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { ACTION_FOR_FINDING, CARD_SELECT, buildCard, cardHash, isFeeRequest } from "@/lib/cards";
import { comparisonFor } from "@/lib/compare";
import { db as defaultClient } from "@/lib/db";
import { scopedFor, type ScopedDb } from "@/lib/db-scoped";
import { recordFeeRefundWatch, recordFindingDone, retireAnsweredTopics } from "@/lib/outcomes";
import { feeRefundWatchOf } from "@/lib/prefill/fee-watch";
import { localDate, timezoneOf } from "@/lib/today";
import { isAgentAction, startAgent } from "@/lib/agent/run";
import { conciergeMode } from "@/lib/concierge-mode";
import { hasKit } from "@/lib/diy";
import { learnFromAnswer } from "@/lib/memory/learn";
import { PlanOptionsError, parsePlanOptions } from "@/lib/plan-options";
import { partnerForUser } from "@/lib/referrals";

// Yes, no, or "I'll do it myself" on a decision card. Every answer is kept with the card
// exactly as shown. A yes approves the finding and queues an action for the concierge
// team; a no declines it, and can be undone for a few seconds; do-it-yourself puts the
// finding in progress with no action for the team, until the person marks it done.

const STATUS_FOR: Record<DecisionChoice, FindingStatus> = {
  yes: "approved",
  no: "declined",
  diy: "in_progress",
};

// How long the page offers "Undo" after a no.
export const UNDO_WINDOW_SECONDS = 10;
// Extra time the server allows, for a slow network.
const UNDO_GRACE_SECONDS = 5;

// Where a subscription check came from when it's the person's own answer, not a model's.
const PERSON_ANSWERED = "person";

// Findings the person hasn't answered yet.
const DECIDABLE: FindingStatus[] = ["new", "shown"];

export type DecisionErrorCode =
  "not_found" | "already_decided" | "card_changed" | "cannot_undo" | "no_kit" | "bad_options";

export class DecisionError extends Error {
  constructor(
    readonly code: DecisionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

type Options = { client?: PrismaClient; now?: Date };

export type DecisionResult = {
  decisionId: string;
  actionId: string | null;
  // Read-only mode: a Yes from a real account was recorded as the person's own to do (a DIY
  // decision with its kit), with nothing queued for anyone.
  diy?: boolean;
  // When the action agent took the action: its first job, for the caller to run now.
  agentJobId?: string;
};

export type Answer = {
  findingId: string;
  choice: DecisionChoice;
  cardHash: string;
  // Where it was answered (the card by default), and options changed before a yes.
  source?: DecisionSource;
  options?: Record<string, unknown>;
  // For source "rule": which rule (src/config/rules.ts).
  ruleKey?: string;
};

// The option picked to switch to (spec step 76), checked against the comparison as it is
// now and kept as it was shown, since the catalog can change. "keep" (or nothing) keeps
// what they have.
async function switchChoice(
  userId: string,
  finding: { type: FindingType; evidence: unknown },
  switchTo: unknown,
  client: PrismaClient,
): Promise<Record<string, string | number> | null> {
  if (switchTo === undefined || switchTo === null || switchTo === "" || switchTo === "keep") {
    return null;
  }
  const comparison = await comparisonFor(finding, { userId, client });
  const chosen = comparison
    ? [comparison.pick, ...comparison.runnersUp].find((s) => s.option.id === switchTo)
    : undefined;
  if (!comparison || !chosen) {
    throw new DecisionError("bad_options", "That option isn't available anymore. Look again.");
  }
  const { option } = chosen;
  const { current } = comparison;
  return {
    switchTo: option.id,
    switchKind: option.kind,
    switchName: option.name,
    switchProvider: option.provider,
    switchSavingCents: chosen.savingCents,
    switchWasPick: option.id === comparison.pick.option.id ? 1 : 0,
    ...(option.monthlyCents !== null ? { switchMonthlyCents: option.monthlyCents } : {}),
    ...(option.apyBps !== null ? { switchApyBps: option.apyBps } : {}),
    ...(option.signUpUrl ? { switchSignUpUrl: option.signUpUrl } : {}),
    // What they had, so the saving can be counted from the real new charges (step 77).
    ...(current.kind === "bill"
      ? { switchFromMonthlyCents: current.monthlyCents }
      : { switchAmountCents: current.amountCents, switchFromRateBps: current.currentRateBps }),
  };
}

// "Is it a subscription to cancel?" answered yes: now it is one, so its cost counts as a saving and
// the next scan treats it as one the person confirmed, as if Claude had (src/detection/engine.ts).
// A no says nothing about what it is: it may be a plan they're keeping.
async function keepAnswerAboutThePrice(
  db: Pick<ScopedDb, "userId" | "subscriptionChecks" | "findings">,
  finding: { id: string; type: FindingType; evidence: unknown },
  choice: DecisionChoice,
) {
  if (finding.type !== "subscription_review" || choice === "no") return;
  const evidence = finding.evidence as {
    onlyItsPrice?: unknown;
    merchantKey?: unknown;
    annualCostCents?: unknown;
  } | null;
  if (evidence?.onlyItsPrice !== true || typeof evidence.merchantKey !== "string") return;
  const answer = { isSubscription: true, model: PERSON_ANSWERED, promptVersion: PERSON_ANSWERED };
  await db.subscriptionChecks.upsert({
    where: { userId_merchantKey: { userId: db.userId, merchantKey: evidence.merchantKey } },
    create: { userId: db.userId, merchantKey: evidence.merchantKey, ...answer },
    update: answer,
  });
  if (typeof evidence.annualCostCents === "number") {
    await db.findings.updateMany({
      where: { id: finding.id },
      data: {
        annualSavingsCents: evidence.annualCostCents,
        confidence: LLM_SUBSCRIPTION_MAX_CONFIDENCE,
      },
    });
  }
}

export async function recordDecision(
  userId: string,
  answer: Answer,
  { client = defaultClient, now }: Options = {},
): Promise<DecisionResult> {
  const db = scopedFor(userId, client);
  const finding = await db.findings.findFirst({
    where: { id: answer.findingId },
    select: { ...CARD_SELECT, status: true },
  });
  if (!finding) throw new DecisionError("not_found", "That finding doesn't exist.");
  if (!DECIDABLE.includes(finding.status)) {
    throw new DecisionError("already_decided", "You've already answered this one.");
  }
  const card = buildCard(
    finding,
    await partnerForUser(userId, ACTION_FOR_FINDING[finding.type], { client }),
  );
  if (cardHash(card) !== answer.cardHash) {
    throw new DecisionError("card_changed", "This card was updated. Please look at it again.");
  }
  // Read-only mode (CONCIERGE_ACTIONS): for a real account nobody acts for them, so a Yes is
  // theirs to do, with the kit's steps and drafts; nothing goes to the agent or the queue.
  const choice: DecisionChoice =
    answer.choice === "yes" && !(await conciergeMode(userId, { client })) ? "diy" : answer.choice;
  if (choice === "diy" && !hasKit(card.actionType)) {
    throw new DecisionError("no_kit", "There's no do-it-yourself kit for this one.");
  }
  let options: Record<string, string | number> | null = null;
  if (answer.choice === "yes" && answer.options) {
    try {
      options = parsePlanOptions(card.actionType, answer.options);
    } catch (error) {
      if (!(error instanceof PlanOptionsError)) throw error;
      throw new DecisionError("bad_options", error.message);
    }
    const switched = await switchChoice(userId, finding, answer.options.switchTo, client);
    if (switched) options = { ...options, ...switched };
  }
  const source = answer.source ?? "card";
  const result: DecisionResult = await db.transaction(async (tx) => {
    // Claims the finding, so two clicks can't both record an answer.
    const claimed = await tx.findings.updateMany({
      where: { id: finding.id, status: { in: DECIDABLE } },
      data: { status: STATUS_FOR[choice] },
    });
    if (claimed.count === 0) {
      throw new DecisionError("already_decided", "You've already answered this one.");
    }
    const decision = await tx.decisions.create({
      data: {
        userId,
        findingId: finding.id,
        choice,
        cardSnapshot: card as unknown as Prisma.InputJsonObject,
        source,
        ...(options ? { options } : {}),
        ...((source === "rule" || source === "auto") && answer.ruleKey
          ? { ruleKey: answer.ruleKey }
          : {}),
        // The caller's clock when it has one: a rule's monthly limit counts decisions from the
        // month of its `now` (debugger 11-01: stamped with the database's clock, a rule run "on
        // Oct 18" counted against November, and standing-rules.integration failed from Nov 1).
        ...(now ? { createdAt: now } : {}),
      },
      select: { id: true },
    });
    const action =
      choice === "yes"
        ? await tx.actions.create({
            data: { userId, decisionId: decision.id, type: card.actionType },
            select: { id: true },
          })
        : null;
    return {
      decisionId: decision.id,
      actionId: action?.id ?? null,
      ...(choice !== answer.choice ? { diy: true } : {}),
    };
  });

  // The agent works the action itself when it can (src/lib/agent/run.ts).
  // A switch to a picked option is the agent's too, whatever the action (spec step 77).
  // First after the answer is saved: it can't be given again, so a later step that fails must not
  // leave the action with nobody to work it. What it said about the price is kept, and the record of
  // it written, either way.
  try {
    if (result.actionId && (isAgentAction(card.actionType) || options?.switchTo)) {
      result.agentJobId = await startAgent(userId, result.actionId, { client, source });
    }
  } finally {
    try {
      await keepAnswerAboutThePrice(db, finding, choice);
    } finally {
      await logAudit(
        { type: "user", id: userId },
        "decision_made",
        { type: "finding", id: finding.id },
        {
          choice,
          source,
          changed_options: options !== null,
          decision_id: result.decisionId,
          action_id: result.actionId,
        },
      );
    }
  }
  // The person's own answer (not a standing rule's or autopilot's) is evidence of what they act
  // on (src/lib/memory/).
  if (source !== "rule" && source !== "auto") {
    await learnFromAnswer(
      userId,
      { topic: card.findingType, acted: choice !== "no", ref: `decision:${result.decisionId}` },
      { client },
    );
  }
  await retireAnsweredTopics(userId, client);
  const EVENT = { yes: "decision_yes", no: "decision_no", diy: "diy_started" } as const;
  await track(userId, EVENT[choice], {
    finding_type: card.findingType,
    action_type: card.actionType,
    annual_savings_cents: card.annualSavingsCents,
    source,
  });
  return result;
}

// `windowSeconds`: how long after the No it can be undone; a card put away keeps its way back
// longer (PUT_AWAY_UNDO_MINUTES).
export async function undoDecision(
  userId: string,
  decisionId: string,
  {
    client = defaultClient,
    now = new Date(),
    windowSeconds = UNDO_WINDOW_SECONDS,
  }: Options & { windowSeconds?: number } = {},
): Promise<void> {
  const db = scopedFor(userId, client);
  const decision = await db.decisions.findFirst({
    where: { id: decisionId },
    select: { id: true, findingId: true, choice: true, createdAt: true, undoneAt: true },
  });
  if (!decision) throw new DecisionError("not_found", "That decision doesn't exist.");
  const ageSeconds = (now.getTime() - decision.createdAt.getTime()) / 1000;
  if (
    decision.choice !== "no" ||
    decision.undoneAt ||
    ageSeconds > windowSeconds + UNDO_GRACE_SECONDS
  ) {
    throw new DecisionError("cannot_undo", "This answer can't be undone anymore.");
  }

  await db.transaction(async (tx) => {
    const undone = await tx.decisions.updateMany({
      where: { id: decision.id, undoneAt: null },
      data: { undoneAt: now },
    });
    if (undone.count === 0) {
      throw new DecisionError("cannot_undo", "This answer can't be undone anymore.");
    }
    await tx.findings.updateMany({
      where: { id: decision.findingId, status: "declined" },
      data: { status: "shown" },
    });
  });

  await logAudit(
    { type: "user", id: userId },
    "decision_undone",
    { type: "finding", id: decision.findingId },
    { decision_id: decision.id },
  );
  await track(userId, "decision_undone", {});
}

// Revert on a pick made in the chat or on an option card (founder, 2026-10-25: "there should be
// a revert button"): within PICK_UNDO_HOURS and while the team hasn't started, its queued action
// goes, the decision is marked undone, and the pick's own finding is put away under a retired
// key, so the same choice can be made again and nothing comes back as a card. A pick with
// nothing queued ("keep what you have") is simply undone.
export async function undoPick(
  userId: string,
  decisionId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const db = scopedFor(userId, client);
  const decision = await db.decisions.findFirst({
    where: { id: decisionId, source: "chat", undoneAt: null },
    select: {
      id: true,
      findingId: true,
      createdAt: true,
      action: { select: { id: true, status: true } },
      finding: { select: { key: true } },
    },
  });
  const ageHours = decision ? (now.getTime() - decision.createdAt.getTime()) / 3_600_000 : Infinity;
  const started = decision?.action && decision.action.status !== "queued";
  if (!decision || ageHours > PICK_UNDO_HOURS || started) {
    throw new DecisionError(
      "cannot_undo",
      "This can't be taken back anymore: the team has started.",
    );
  }
  await db.transaction(async (tx) => {
    if (decision.action) {
      const removed = await tx.actions.deleteMany({
        where: { id: decision.action.id, status: "queued" },
      });
      if (removed.count === 0) {
        throw new DecisionError(
          "cannot_undo",
          "This can't be taken back anymore: the team has started.",
        );
      }
    }
    await tx.decisions.updateMany({ where: { id: decision.id }, data: { undoneAt: now } });
    await tx.findings.updateMany({
      where: { id: decision.findingId },
      data: {
        status: "declined",
        ...(decision.finding?.key ? { key: `${decision.finding.key}:undone:${decision.id}` } : {}),
      },
    });
  });
  await logAudit(
    { type: "user", id: userId },
    "decision_undone",
    { type: "finding", id: decision.findingId },
    { decision_id: decision.id, source: "chat" },
  );
  await track(userId, "decision_undone", {});
}

// "I did it" on a do-it-yourself decision. Marks the finding done; from then on its
// savings count in saved-to-date, once (a second click changes nothing).
//
// A finding of bank fees is the exception: what the person did is send a request, and a request
// sent is not money back. It records that it was sent (the decision's day, the finding done, the
// audit line and the funnel event) and nothing else: no record of an expected saving
// (suggestion_outcomes) and no figure in saved-to-date (src/lib/membership/service.ts leaves such a
// decision out). Whether the fees come back is for the fee refund watch to say (one row of its own,
// `finding:<id>:refund`, open until a credit is set against a fee the message listed: see
// src/planning/outcomes.ts feeRefundCredits).
export async function markDiyDone(
  userId: string,
  decisionId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const db = scopedFor(userId, client);
  const decision = await db.decisions.findFirst({
    where: { id: decisionId, choice: "diy", undoneAt: null },
    select: { id: true, findingId: true, diyDoneAt: true, createdAt: true },
  });
  if (!decision) throw new DecisionError("not_found", "That decision doesn't exist.");
  if (decision.diyDoneAt) {
    // Marked already. A bank-fees request whose watch was never written (the write failed after the day
    // was kept) is repaired by the next tap, from the day it was first marked; once, so a second tap
    // writes nothing.
    await ensureFeeRefundWatch(userId, decision.findingId, decision.diyDoneAt, decision.createdAt, {
      client,
    });
    return;
  }

  const marked = await db.transaction(async (tx) => {
    const { count } = await tx.decisions.updateMany({
      where: { id: decision.id, diyDoneAt: null },
      data: { diyDoneAt: now },
    });
    if (count > 0) {
      await tx.findings.updateMany({
        where: { id: decision.findingId, status: "in_progress" },
        data: { status: "done" },
      });
    }
    return count > 0;
  });
  if (!marked) return;
  await logAudit(
    { type: "user", id: userId },
    "diy_done",
    { type: "finding", id: decision.findingId },
    { decision_id: decision.id },
  );
  await track(userId, "diy_done", {});
  // The verified savings record: watched from today for the transactions to show it. Not for bank
  // fees: a request sent claims no saving.
  if (await ensureFeeRefundWatch(userId, decision.findingId, now, decision.createdAt, { client })) {
    return;
  }
  await recordFindingDone(userId, decision.findingId, { client, now });
}

// For a bank-fees finding: the fee refund watch, from `sentAt`, once. Returns whether the finding is one
// of bank fees (which has no yearly-saving row of its own).
async function ensureFeeRefundWatch(
  userId: string,
  findingId: string,
  sentAt: Date,
  yesAt: Date,
  { client }: { client: PrismaClient },
): Promise<boolean> {
  const finding = await scopedFor(userId, client).findings.findFirst({
    where: { id: findingId },
    select: { type: true },
  });
  if (!finding || !isFeeRequest(ACTION_FOR_FINDING[finding.type])) return false;
  const listed = await feeRefundWatchOf(userId, findingId, {
    client,
    listedBy: localDate(yesAt, await timezoneOf(userId, { client })),
  });
  if (listed) await recordFeeRefundWatch(userId, findingId, listed, { client, now: sentAt });
  return true;
}

import type { PrismaClient } from "@/generated/prisma/client";
import { scopedFor } from "@/lib/db-scoped";
import { readQuestion, readPlain, type ReadingFacts } from "@/lib/case/choices";
import type { CaseChannel, CaseEvent, Unstamped } from "@/lib/case/events";
import { readKey } from "@/lib/case/inbound";
import { setStatus, type LoadedAction, type Options } from "@/lib/agent/action";
import { PRACTICE_MAX_ANSWERS } from "@/config/negotiation";
import { planSend, type PlannedSend } from "@/lib/agent/send";
import { decide } from "../jane/decide";
import { hasEvidence } from "../jane/messages";
import type { Reading } from "../jane/offer";
import { readDeskReply, type ReplyReader } from "../jane/read-reply";
import { offerChoice } from "./choices";
import { historyOf, practiceFactsOf } from "./facts";
import { offerToDo } from "./words";

// A practice vendor's reply, read by rules and acted on: one short reaction. Nothing here asks an AI;
// `read` is where one could be put (off, and not built).

type Deps = {
  client: PrismaClient;
  now: Date;
  notify: NonNullable<Options["notify"]>;
  // Runs the send just planned, here and now (the job's own retry covers a failure).
  run: (planned: PlannedSend) => Promise<unknown>;
  read?: ReplyReader;
};

const HOW: ReadingFacts = { source: "rules", rulesBecause: "sample_person", ai: null };
const ANSWER_LIMIT = PRACTICE_MAX_ANSWERS;

// The kind of reply in words, for the team's page (the column holds a sentence, never the vendor's).
const SUMMARY: Record<Reading["kind"], string> = {
  offer: "an offer",
  refusal: "a no, with no offer",
  asks_account: "asks for the account number and address",
  asks_secret: "asks for something Jane never shares",
  asks_identity: "asks whether Jane is a person",
  holder_only: "will only talk to the account holder",
  unclear: "couldn't be placed",
};

export const channelOf = (subject: string): CaseChannel =>
  /^(Re: )?Call\b/i.test(subject) ? "voice" : "email";

export async function practiceReply(
  userId: string,
  action: LoadedAction,
  mail: { subject: string; body: string },
  messageId: string,
  arrival: string,
  { client, now, notify, run, read = readDeskReply }: Deps,
): Promise<void> {
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id);
  if (!facts) throw new Error("This isn't a practice case");
  const channel = channelOf(mail.subject);
  const reading: Reading = read(mail.body, { currentCents: facts.jane.currentCents });
  await scopedFor(userId, client).agentMessages.updateMany({
    where: { id: messageId },
    data: { outcome: reading.kind, summary: SUMMARY[reading.kind] },
  });
  const options = { client, now, notify };
  const once = { dedupeKey: readKey(arrival) };
  const answersBefore = await scopedFor(userId, client).caseEvents.count({
    where: {
      actionId: action.id,
      type: "reply_read",
      payload: { path: ["next"], equals: "answer" },
    },
  });
  const readAs = (
    outcome: "needs_info" | "needs_person",
    next?: "answer" | "ask" | "never_share",
  ) =>
    ({
      type: "reply_read",
      channel,
      messageId,
      outcome,
      ...(next ? { next } : {}),
    }) as const satisfies Unstamped;

  switch (reading.kind) {
    case "asks_secret":
      await setStatus(
        userId,
        action,
        readAs("needs_info", "never_share"),
        {
          handoffReason: "The vendor asked for something Jane never shares.",
          agentNextAt: null,
          userTodo: `${facts.jane.vendorName} asked for something Jane never shares. Don't send it; if it looks genuine, contact them yourself.`,
        },
        options,
        {
          ...once,
          decision: readQuestion(HOW, "never_share", {
            asked: "never",
            factsAsked: [],
            knowsThem: false,
            answersSoFar: answersBefore,
            answerLimit: ANSWER_LIMIT,
          }),
        },
      );
      return;
    case "holder_only":
      await setStatus(
        userId,
        action,
        readAs("needs_person"),
        {
          handoffReason: "The vendor wants to hear from the account holder.",
          agentNextAt: null,
          userTodo: `${facts.jane.vendorName} will only talk to the account holder.`,
        },
        options,
        { ...once, decision: readPlain(HOW, "needs_person") },
      );
      return;
    case "asks_account":
    case "asks_identity": {
      const code = reading.kind === "asks_account" ? "account" : "identity";
      const asked = {
        asked: "facts" as const,
        factsAsked: code === "account" ? ["account_digits", "service_address"] : ["identity"],
        answersSoFar: answersBefore,
        answerLimit: ANSWER_LIMIT,
      };
      // A desk that keeps asking has had its answers: the owner has the case, and the record says why
      // Jane didn't answer again.
      if (answersBefore >= ANSWER_LIMIT) {
        await setStatus(
          userId,
          action,
          readAs("needs_info", "ask"),
          {
            handoffReason: "The vendor keeps asking questions.",
            agentNextAt: null,
            userTodo: `${facts.jane.vendorName} keeps asking questions. Jane has answered as many as it may; the case is with you.`,
          },
          options,
          { ...once, decision: readQuestion(HOW, "ask", { ...asked, knowsThem: true }) },
        );
        return;
      }
      const planned = await planSend(
        userId,
        action.id,
        {
          event: { ...readAs("needs_info", "answer"), at: now } as CaseEvent,
          decision: readQuestion(HOW, "answer", {
            asked: "facts",
            factsAsked: code === "account" ? ["account_digits", "service_address"] : ["identity"],
            knowsThem: true,
            answersSoFar: answersBefore,
            answerLimit: ANSWER_LIMIT,
          }),
          send: "answer",
          practice: code,
          ...once,
        },
        { client, now },
      );
      if (planned) await run(planned).catch(() => {});
      return;
    }
    default:
      break;
  }

  // An offer, a refusal, or a reply that could not be placed.
  const { progress, lastOffer } = await historyOf(userId, action.id, client);
  void lastOffer;
  const verdict = decide(reading, {
    currentCents: facts.jane.currentCents,
    limits: facts.limits,
    progress: { ...progress, round: progress.round + 1 },
    evidenceAvailable: hasEvidence(facts.jane),
  });
  const offer = reading.kind === "offer" ? reading.offer : null;
  const fee = offer?.feesRemoved.reduce((t, f) => t + f.cents, 0) ?? 0;
  const event = {
    type: "offer_read",
    channel,
    messageId,
    kind: reading.kind === "offer" || reading.kind === "refusal" ? reading.kind : "unclear",
    next: verdict.next,
    round: progress.round + 1,
    ...(verdict.tier ? { tier: verdict.tier } : {}),
    ...(verdict.angle ? { angle: verdict.angle } : {}),
    ...(offer
      ? {
          monthlyCents: offer.monthlyCents,
          months: offer.months ?? 0,
          contractMonths: offer.contractMonths,
          ...(offer.contractUnknown ? { contractUnknown: true } : {}),
          serviceChange: offer.serviceChange,
          creditCents: offer.creditCents,
          feesRemovedCents: fee,
          paperFeeRemoved: offer.feesRemoved.some((f) => f.code === "paper_bill"),
        }
      : {}),
  } as const satisfies Unstamped;
  const decision = offerChoice(verdict);

  if (verdict.next === "ask_owner" || verdict.next === "hand_off") {
    await setStatus(
      userId,
      action,
      event,
      {
        agentNextAt: null,
        handoffReason:
          verdict.next === "hand_off" ? "Jane can't get more; the owner decides." : null,
        userTodo:
          verdict.next === "ask_owner" && offer
            ? offerToDo(facts.jane.vendorName, offer)
            : `Jane got as far as it could with ${facts.jane.vendorName}. See what was tried on this page.`,
      },
      options,
      { ...once, decision },
    );
    return;
  }
  const planned = await planSend(
    userId,
    action.id,
    {
      event: { ...event, at: now } as CaseEvent,
      decision,
      send: "answer",
      practice:
        verdict.next === "accept"
          ? "accept"
          : verdict.next === "call"
            ? "call"
            : `push_back:${verdict.angle}`,
      ...once,
    },
    { client, now },
  );
  if (planned) await run(planned).catch(() => {});
}

import * as choices from "../choices";
import type { Decision } from "../decisions";

const ai = {
  model: "claude-opus-5-5",
  ms: 900,
  inputTokens: 400,
  outputTokens: 40,
  passed: ["answered"],
  failed: [],
  used: true,
};
const how: choices.ReadingFacts = { source: "llm", ai };
const question: choices.QuestionFacts = {
  asked: "facts",
  factsAsked: ["card_last4"],
  knowsThem: true,
  answersSoFar: 0,
  answerLimit: 2,
};
const call: choices.CallFacts = {
  heard: "lowered",
  monthlyCents: 8_000,
  newMonthlyCents: 6_000,
  acceptsSimpleOffers: false,
  withinTheirLimit: false,
  lowestBelievedPercent: 30,
};
export const mark: choices.MarkFacts = {
  send: "request",
  via: "resend",
  earlierTries: 1,
  refusedTries: 0,
};

// Every way each decision can come out, one of each.
export const EVERY_DECISION: Decision[] = [
  choices.takeOn("card", 0),
  choices.takeOn("link", 1),
  ...(["email", "own_cancel", "switch", "insurance_switch", "call"] as const).map((s) =>
    choices.goAhead(s),
  ),
  ...(
    [
      ["email", "real_account"],
      ["email", "email_off"],
      ["email", "no_support_email"],
      ["call", "calls_off"],
      ["call", "script_check"],
      ["insurance_switch", "no_partner"],
    ] as const
  ).map(([route, why]) => choices.toTeam(route, why)),
  choices.messagePassed({ ai }),
  choices.messageStopped("message_check"),
  choices.timer(0, 2, "follow_up"),
  choices.timer(2, 2, "team"),
  ...(["send", "record", "ask_a_person", "skip"] as const).map((c) => choices.sendMark(c, mark)),
  choices.sendMark("send", mark, { sameKeyStillGood: true }),
  choices.noLongerWanted("follow_up"),
  choices.realAccount("answer"),
  choices.sendGaveUp("request", 5, 5),
  choices.readingGaveUp(5, 5),
  choices.detailGone(["card_last4"]),
  choices.taken("email"),
  choices.taken("voice", { again: true }),
  ...(["unverified", "other_sender", "not_waiting", "taken"] as const).map((why) =>
    choices.keptUnread("email", why),
  ),
  ...(["done", "refused", "needs_person", "unclear"] as const).map((o) =>
    choices.readPlain(how, o),
  ),
  ...(["answer", "ask", "never_share"] as const).map((next) =>
    choices.readQuestion(how, next, question),
  ),
  choices.readQuestion({ source: "rules", rulesBecause: "ai_off", ai: null }, "ask", {
    ...question,
    knowsThem: false,
  }),
  choices.ownerAnswered(),
  choices.ownerOnOffer(true),
  choices.ownerOnOffer(false),
  ...(
    ["lowered", "offer", "needs_person", "refused", "no_answer", "price_check", "unclear"] as const
  ).map((r) => choices.callRead(r, call)),
  choices.callRead("lowered", { ...call, withinTheirLimit: true }),
  ...(["confirmed", "charged_after_cancel", "remind", "wait"] as const).map((c) =>
    choices.cancelWatch(c, { saidTheyCancelled: true, chargedOn: "2027-01-02" }),
  ),
  choices.switchSeen({ yearlySavingCents: 9_600 }),
  ...(["switch_new_service", "switch_not_seen", "payment_late", "payment_failed"] as const).map(
    (why) => choices.switchToTeam(why, {}),
  ),
  ...[true, false].map((closing) =>
    choices.refundCounted(closing, {
      expectedCents: 6_420,
      cameBackCents: 6_420,
      credits: 1,
      enoughFromPercent: 90,
    }),
  ),
  ...(["verified", "held", "not_seen", "done"] as const).map((to) =>
    choices.savingChecked(to, { cents: 100, before: "done", graceDays: 45 }),
  ),
  choices.teamSet("queued", "in_progress", true),
];

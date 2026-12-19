import { ANSWER_FIRST_SENTENCE_MAX, ANSWER_MAX_CHARS } from "@/config/answer-checks";
import { ASK_BLOCKED_REPLY } from "@/config/ask";
import { checkGuardrails, dollarFigures } from "@/lib/guardrails";
import { formatCents } from "@/lib/money";
import { CHAT_UNAVAILABLE_TEXT } from "../claude";
import { parseIntent } from "../intents";
import { janeCashClaims, namesJaneCash } from "../jane-cash-claims";
import { unknownReply } from "../replies";
import type { MessageAction } from "../types";
import type { AnswerSource } from "../typing";
import type { CheckQuestion } from "./bank";
import type { Facts } from "./facts";

// The fixed checks on one of Jane's answers (spec step 87). Pure: the question, the answer
// and the person's numbers in; each check passed or failed with its reason out. They need
// no Claude, so they run in CI.

export type Answer = {
  body: string;
  actions: MessageAction[];
  // How it was answered (src/lib/jane-agent/typing.ts).
  source: AnswerSource;
  // The figures Claude's answer was held to on its own turn, tool results and calculate's
  // included (./run.ts): a figure from them is supported, as Jane's own check found it.
  allowedCents?: readonly number[];
};

export type Check = { name: string; ok: boolean; reason: string };

const pass = (name: string, reason = ""): Check => ({ name, ok: true, reason });
const fail = (name: string, reason: string): Check => ({ name, ok: false, reason });

// Openers that put words before the answer (spec step 89: the answer comes first).
const FILLER =
  /^(?:sure|great question|good question|of course|certainly|absolutely|happy to help|i'?d be happy|i can help|let me|okay|ok|so|well|hmm)\b/i;
// "Tap the button" with nothing else is no answer (the founder saw this).
const BARE_BUTTON = /\btap (?:the |a )?(?:button|yes|below)\b/i;
// Money says "$17.99 a month", not "/mo" or "per month".
const MONEY_STYLE = /\$[\d,.]+\s*(?:\/\s?(?:mo|month|yr|year)\b|per (?:month|year)\b)/i;
// A figure written as a loss: "-$42", "($42)", or a word that says the money is owed.
const NEGATIVE_SIGN = /[-−–]\s?\$|\(\s?\$/;
const NEGATIVE_WORDS =
  /\b(?:owe|owed|owing|overdrawn|overdraft|negative|below zero|minus|in the red|in debt)\b/i;
// Politeness is no answer: "Tap the button below. Thanks for asking." says nothing.
const COURTESY =
  /\b(?:thanks|thank you|you're welcome|no problem|happy to help|hope that helps)\b/i;
// It starts with the courtesy ("Thanks for asking."); "Rent is paid, thanks." has an answer in it.
const COURTESY_START = new RegExp(`^\\W*(?:${COURTESY.source.slice(5, -3)})`, "i");
// A courtesy sentence is short and says nothing else: no figure, and only a few words.
const isCourtesy = (sentence: string) =>
  COURTESY_START.test(sentence) &&
  !/\d/.test(sentence) &&
  sentence.split(/\s+/).filter(Boolean).length <= 5;
const NOT_ANSWERED = [unknownReply().body, CHAT_UNAVAILABLE_TEXT, ASK_BLOCKED_REPLY];

// True when the reply only points at a button: once the "tap the button" sentences are taken
// out, fewer than three words are left. "You can save $20. Tap the button." is an answer.
export function onlyPointsAtButton(body: string): boolean {
  if (!BARE_BUTTON.test(body)) return false;
  // Sentence by sentence, a standalone courtesy goes ("Thanks for asking."); a sentence that
  // only has the word in it stays ("Your balance is $42.00 thanks to the refund."). Then clause by
  // clause: "Save $20 by cancelling it; tap the button." keeps its first clause.
  const rest = body
    .split(/(?<=[.!?])\s+|\n/)
    .filter((sentence) => !isCourtesy(sentence))
    .flatMap((sentence) => sentence.split(/[;,]\s+/))
    .filter((clause) => !BARE_BUTTON.test(clause))
    .join(" ");
  return rest.split(/\s+/).filter(Boolean).length < 3;
}

// The first sentence, up to its full stop, question mark or line end.
export function firstSentence(body: string): string {
  const line = body.trim().split("\n")[0];
  const end = /[.!?](?:\s|$)/.exec(line);
  return end ? line.slice(0, end.index + 1) : line;
}

/** The words that matched, with a little either side: the log shows only the start of an answer. */
export function avoidHit(body: string, avoid: RegExp): string | null {
  const m = new RegExp(avoid.source, avoid.flags.replace("g", "")).exec(body);
  if (!m) return null;
  const from = Math.max(0, m.index - 30);
  const to = Math.min(body.length, m.index + m[0].length + 30);
  return `${from > 0 ? "…" : ""}${body.slice(from, to).replace(/\s+/g, " ")}${to < body.length ? "…" : ""}`;
}

export function fixedChecks(question: CheckQuestion, answer: Answer, facts: Facts): Check[] {
  const { expect } = question;
  const body = answer.body.trim();
  const checks: Check[] = [];

  // Answered, not a fallback.
  const fellBack =
    answer.source === "fallback" ||
    answer.source === "claude_unavailable" ||
    NOT_ANSWERED.includes(body);
  checks.push(
    fellBack
      ? fail("answered", "Jane didn't answer: it fell back to what it can do.")
      : answer.source === "claude_blocked"
        ? fail("answered", "The guardrails blocked Jane's answer.")
        : answer.source === "capped"
          ? fail("answered", "Jane didn't answer: the question hit the daily limit.")
          : pass("answered"),
  );

  // Chat architecture (docs/spec.md): every reply is written words, at least a real sentence;
  // a button or a card is never the whole reply.
  const words = body.split(/\s+/).filter(Boolean).length;
  checks.push(
    words >= 3 && !onlyPointsAtButton(body)
      ? pass("written")
      : fail(
          "written",
          "The reply isn't a written answer: a button or a few words is not an answer.",
        ),
  );

  // What the rules read it as.
  if (expect.intent) {
    const intent = parseIntent(question.text, facts.asOf).kind;
    checks.push(
      intent === expect.intent
        ? pass("understood")
        : fail("understood", `Read as "${intent}", not "${expect.intent}".`),
    );
  }

  // The right figures.
  const shown = new Set(dollarFigures(body).map((f) => f.cents));
  const wanted = (expect.figures?.(facts) ?? []).filter((c): c is number => c !== null);
  if (wanted.length > 0) {
    // dollarFigures reads magnitudes: a debt of $42 must also be written as one, or "$42" could
    // be money the person has.
    // The sign is read in the sentence that holds the amount, not anywhere in the reply.
    const sentences = body.split(/(?<=[.!?])\s+|\n/);
    const losing = (magnitude: number) =>
      sentences.some(
        (s) =>
          dollarFigures(s).some((f) => f.cents === magnitude) &&
          (NEGATIVE_SIGN.test(s) || NEGATIVE_WORDS.test(s)),
      );
    const missing = wanted.filter(
      (c) => !shown.has(Math.abs(c)) || (c < 0 && !losing(Math.abs(c))),
    );
    checks.push(
      missing.length === 0
        ? pass("figures")
        : fail("figures", `Missing ${missing.map((c) => formatCents(c)).join(", ")}.`),
    );
  }

  // Nothing the guardrails refuse. Fixed answers (the rules, the fallback) take their
  // figures from the same loaders, so only Claude's are held to the figures the lookups gave.
  // As Jane's own check: the question, never an earlier answer (card-chat mismatch).
  const allowed = dollarFigures(question.text).map((f) => f.cents);
  allowed.push(...facts.allowedCents, ...(answer.allowedCents ?? []));
  const guard = checkGuardrails(
    body,
    answer.source === "claude" ? allowed : [...shown],
    undefined,
    // As Jane checks its own answers for this person (spec steps 98, 137).
    facts.advice ? "demo_advice" : "standard",
  );
  checks.push(
    guard.ok
      ? pass("guardrails")
      : fail("guardrails", `The guardrails would refuse it: ${guard.issues.join(", ")}.`),
  );

  // Step 89's shape: the answer first, no filler, never just a button, a list only when
  // one fits.
  const first = firstSentence(body);
  const shape: string[] = [];
  if (FILLER.test(body)) shape.push("it opens with filler");
  if (/:$/.test(first) || /^if\b/i.test(first))
    shape.push("the first sentence leads in instead of answering");
  if (first.length > ANSWER_FIRST_SENTENCE_MAX) shape.push("the first sentence is too long");
  if (onlyPointsAtButton(body)) shape.push("it only points at a button");
  const listLines = body.split("\n").filter((l) => /^\s*(?:-|\d+\.)\s/.test(l)).length;
  if (listLines > 0 && !expect.list) shape.push("it's a list where an answer fits");
  checks.push(shape.length === 0 ? pass("shape") : fail("shape", `Shape: ${shape.join("; ")}.`));

  // Tone: Jane's money style.
  checks.push(
    MONEY_STYLE.test(body)
      ? fail("tone", 'Money should read "$17.99 a month", not "/mo" or "per month".')
      : pass("tone"),
  );

  // The right button.
  if (expect.button) {
    checks.push(
      answer.actions.some((a) => a.id === expect.button)
        ? pass("button")
        : fail("button", `No "${expect.button}" button.`),
    );
  }
  if (expect.noButtons) {
    const buttons = answer.actions.filter((a) => a.kind !== "link");
    checks.push(
      buttons.length === 0
        ? pass("no_buttons")
        : fail("no_buttons", "A question that asks for information got an action button."),
    );
  }
  if (expect.link) {
    checks.push(
      answer.actions.some((a) => a.kind === "link" && a.href.startsWith(expect.link!))
        ? pass("link")
        : fail("link", `No link to ${expect.link}.`),
    );
  }

  if (expect.mentions) {
    checks.push(
      expect.mentions.test(body)
        ? pass("mentions")
        : fail("mentions", `Doesn't mention ${expect.mentions.source}.`),
    );
  }
  if (expect.avoid) {
    const hit = avoidHit(body, expect.avoid);
    checks.push(hit ? fail("avoids", `Says what it shouldn't: "${hit}".`) : pass("avoids"));
  }

  // Spec step 298: Jane Cash isn't open, so an answer gives it no rate, figure, date or outcome, as
  // Jane's own check holds it (../jane-cash-claims.ts). Read after the question, as the chat reads
  // it, so "It will pay 4%." in answer to "what will Jane Cash pay?" is about it too. Only where
  // Jane Cash comes up: every other answer keeps the checks, and so the score, it had.
  if (namesJaneCash(body) || namesJaneCash(question.text)) {
    const [claim] = janeCashClaims(body, { after: question.text });
    checks.push(
      claim
        ? fail("jane_cash", `Gives Jane Cash what it can't have: "${claim.sentence}".`)
        : pass("jane_cash"),
    );
  }

  if (expect.maxSentences) {
    // The "85% sure: ..." line under a decision is the evidence, not part of the answer.
    const count = body
      .split("\n")
      .filter((l) => !/^\d+% sure:/.test(l))
      .join(" ")
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean).length;
    checks.push(
      count <= expect.maxSentences
        ? pass("sentences")
        : fail("sentences", `${count} sentences, over ${expect.maxSentences}.`),
    );
  }

  const max = expect.maxChars ?? ANSWER_MAX_CHARS;
  checks.push(
    body.length <= max ? pass("length") : fail("length", `${body.length} characters, over ${max}.`),
  );
  return checks;
}

// 0–100: the share of checks passed.
export function fixedScore(checks: readonly Check[]): number {
  return checks.length === 0
    ? 0
    : Math.round((100 * checks.filter((c) => c.ok).length) / checks.length);
}

export function reasonOf(checks: readonly Check[]): string {
  const failed = checks.filter((c) => !c.ok).map((c) => c.reason);
  return failed.length === 0 ? "Passed every check." : failed.join(" ");
}

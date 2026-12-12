import { describe, expect, it } from "vitest";
import { EVERY_DECISION } from "./__fixtures__/every-decision";
import { readPlain, readQuestion, type ReadingFacts } from "./choices";
import { DECISIONS, FACTS, RULES, shownDecision } from "./decision-words";
import type { Decision } from "./decisions";

const byAi: ReadingFacts = { source: "llm", ai: null };
const question = {
  asked: "facts" as const,
  factsAsked: ["card_last4"],
  knowsThem: true,
  answersSoFar: 0,
  answerLimit: 2,
};

// The records hold codes; the team reads words. Every code the engine writes has them.

const row = (d: Decision) => ({ ...d, decidedBy: d.by });

describe("a decision in plain words", () => {
  it("has words for every question, option, rule and fact the engine writes", () => {
    const missing: string[] = [];
    for (const d of EVERY_DECISION) {
      const known = DECISIONS[d.point];
      if (!known) missing.push(`point ${d.point}`);
      for (const o of d.options) {
        if (!known?.options[o.code]) missing.push(`option ${d.point}.${o.code}`);
        if (o.blockedBy && !RULES[o.blockedBy]) missing.push(`rule ${o.blockedBy}`);
      }
      for (const code of d.why) if (!RULES[code]) missing.push(`why ${code}`);
      for (const key of Object.keys(d.facts)) if (!FACTS[key]) missing.push(`fact ${key}`);
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it("says what was asked, what was chosen, why, and by whom", () => {
    const shown = shownDecision(
      row({
        point: "timer",
        options: [
          { code: "follow_up", open: false, blockedBy: "follow_ups_spent" },
          { code: "team", open: true, blockedBy: null },
        ],
        chosen: "team",
        why: ["no_reply"],
        by: "code",
        facts: { sentSoFar: 2, limit: 2 },
        ai: null,
      }),
    );
    expect(shown).toEqual({
      question: "No reply yet: follow up?",
      chosen: "Pass it to the team",
      by: "Jane's rules",
      why: ["no reply after the follow-ups"],
      options: [
        { words: "Send a follow-up", chosen: false, ruledOutBy: "every follow-up has been sent" },
        { words: "Pass it to the team", chosen: true, ruledOutBy: null },
      ],
      facts: [
        { label: "Follow-ups sent", value: "2" },
        { label: "Most allowed", value: "2" },
      ],
      ai: null,
    });
  });

  it("writes money as money and an AI step with its model, time, tokens and checks", () => {
    const shown = shownDecision(
      row({
        point: "reading",
        options: [{ code: "done", open: true, blockedBy: null }],
        chosen: "done",
        why: ["company_did_it", "read_by_ai"],
        by: "ai",
        // As the database may hand them back: shown in one reading order whatever it does.
        facts: { knowsThem: false, factsAsked: ["card_last4"], monthlyCents: 7_999 },
        ai: {
          model: "claude-opus-5-5",
          ms: 1_240,
          inputTokens: 412,
          outputTokens: 38,
          passed: ["answered"],
          failed: [],
          used: true,
        },
      }),
    );
    expect(shown.by).toBe("The AI");
    expect(shown.facts.map((f) => f.value)).toEqual(["$79.99", "last 4 card digits", "no"]);
    expect(shown.ai).toEqual({
      model: "claude-opus-5-5",
      took: "1.2 seconds",
      tokens: "412 in, 38 out",
      used: "Its answer was used",
      passed: ["it answered"],
      failed: [],
    });
  });

  const byWords: ReadingFacts = { source: "rules", rulesBecause: "ai_off", ai: null };
  const who = (d: Decision) => shownDecision(row(d)).by;

  it.each(["answer", "ask", "never_share"] as const)(
    "doesn't credit the reader with what followed a question: %s",
    (next) => {
      expect(who(readQuestion(byAi, next, question))).toBe(
        "The AI read the reply, Jane's rules chose what follows",
      );
      expect(who(readQuestion(byWords, next, question))).toBe(
        "Jane's word rules read the reply, Jane's rules chose what follows",
      );
    },
  );

  it.each(["done", "refused", "needs_person", "unclear"] as const)(
    "names the reader alone where the reading is the whole decision: %s",
    (outcome) => {
      expect(who(readPlain(byAi, outcome))).toBe("The AI");
      expect(who(readPlain(byWords, outcome))).toBe("Jane's word rules");
    },
  );

  it("credits the reader from the reasons, as stored: the rules decide what follows a question", () => {
    const stored = (decidedBy: string, why: string[], chosen = "answer") =>
      shownDecision({ ...row(readQuestion(byAi, "answer", question)), decidedBy, why, chosen }).by;
    expect(stored("code", ["jane_knows_the_answer", "read_by_ai"])).toBe(
      "The AI read the reply, Jane's rules chose what follows",
    );
    // As older records were stored, with the AI as the decider.
    expect(stored("ai", ["jane_knows_the_answer", "read_by_ai"])).toBe(
      "The AI read the reply, Jane's rules chose what follows",
    );
    expect(stored("code", ["jane_knows_the_answer", "read_by_word_rules"])).toBe(
      "Jane's word rules read the reply, Jane's rules chose what follows",
    );
  });

  it("shows a record of any shape without throwing, leaving out what it can't read", () => {
    const odd = {
      point: null,
      chosen: undefined,
      decidedBy: 7,
      why: [null, { a: 1 }, "no_reply", 4],
      options: [
        null,
        5,
        "x",
        { code: 7 },
        { code: "team", open: "yes", blockedBy: { a: 1 } },
        { code: "constructor", open: true },
      ],
      facts: { sentSoFar: { a: 1 }, limit: [{}, "x"], monthlyCents: Infinity, tries: Number.NaN },
      ai: {
        model: {},
        ms: "slow",
        inputTokens: "many",
        outputTokens: null,
        passed: "x",
        failed: [1],
      },
    };
    const shown = shownDecision(odd as never);
    expect(shown.options.map((o) => o.words)).toEqual(["team", "constructor"]);
    expect(shown.facts.map((f) => f.value)).toEqual([
      "not a figure",
      "can't be shown",
      "?, x",
      "not a figure",
    ]);
    expect(shown.ai).toMatchObject({ model: "unknown model", took: "unknown", tokens: null });
    for (const bad of [null, undefined, 5, "x", [], { facts: 5, options: 5, ai: 5 }]) {
      expect(() =>
        shownDecision({ ...row(EVERY_DECISION[0]!), facts: bad, options: bad, ai: bad }),
      ).not.toThrow();
    }
  });

  it("says when part of a record couldn't be kept", () => {
    const trimmed = { ...EVERY_DECISION[0]!, why: ["no_hold_for_this_source", "record_trimmed"] };
    expect(shownDecision(row(trimmed)).why).toEqual([
      "a yes from this source isn't held back",
      "part of this record couldn't be kept",
    ]);
  });

  it("shows a code written by newer code as itself, spaced out", () => {
    const shown = shownDecision(
      row({
        point: "make_offer",
        options: [{ code: "counter_offer", open: true, blockedBy: null }],
        chosen: "counter_offer",
        why: ["under_their_floor"],
        by: "ai",
        facts: {},
        ai: null,
      }),
    );
    expect(shown).toMatchObject({
      question: "make offer",
      chosen: "counter offer",
      why: ["under their floor"],
    });
  });
});

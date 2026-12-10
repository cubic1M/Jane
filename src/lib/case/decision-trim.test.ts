import { describe, expect, it } from "vitest";
import { EVERY_DECISION } from "./__fixtures__/every-decision";
import * as choices from "./choices";
import { assertDecision, keepDecision, TRIMMED, type Decision } from "./decisions";

// A record that fails its own check is trimmed, never thrown, and never keeps what failed.

const BAD = "They said no, call 555-123-4567";
const base = choices.switchSeen({ yearlySavingCents: 900 });
const ai = {
  model: "claude-opus-5-5",
  ms: 1,
  inputTokens: null,
  outputTokens: null,
  passed: [],
  failed: [],
  used: true,
};

describe("a record that fails its own check", () => {
  it("is none the engine describes: every one is kept whole", () => {
    for (const decision of EVERY_DECISION) {
      expect(keepDecision(decision)).toEqual({ kept: decision, failed: [] });
    }
  });

  it("loses the failing fact, says it was trimmed and keeps the rest", () => {
    const decision = choices.switchSeen({ payment: BAD, yearlySavingCents: 900 });
    expect(keepDecision(decision)).toEqual({
      kept: { ...decision, why: [...decision.why, TRIMMED], facts: { yearlySavingCents: 900 } },
      failed: ["facts.payment"],
    });
  });

  it.each<[string, Decision]>([
    ["a fact", { ...base, facts: { note: BAD } }],
    ["a list in a fact", { ...base, facts: { notes: ["fine", BAD] } }],
    ["a fact's name", { ...base, facts: { [BAD]: 1 } }],
    ["a reason", { ...base, why: [...base.why, BAD] }],
    ["the AI's part", { ...base, ai: { ...ai, model: BAD } }],
    [
      "a way not taken",
      { ...base, options: [...base.options, { code: "x", open: false, blockedBy: BAD }] },
    ],
  ])("never holds the bad value, in %s, nor names it", (_, decision) => {
    const { kept, failed } = keepDecision(decision);
    expect(failed.length).toBeGreaterThan(0);
    expect(JSON.stringify([kept, failed])).not.toContain(BAD);
    expect(kept!.why.at(-1)).toBe(TRIMMED);
    expect(() => assertDecision(kept!)).not.toThrow();
  });

  it.each<[string, Decision]>([
    ["the choice is a sentence", { ...base, chosen: BAD }],
    ["the question is a sentence", { ...base, point: BAD }],
    ["the choice was ruled out", { ...base, chosen: "team" }],
    ["it isn't a decision at all", null as unknown as Decision],
  ])("keeps nothing when %s", (_, decision) => {
    const { kept, failed } = keepDecision(decision);
    expect(kept).toBeNull();
    expect(failed.length).toBeGreaterThan(0);
    expect(JSON.stringify(failed)).not.toContain(BAD);
  });
});

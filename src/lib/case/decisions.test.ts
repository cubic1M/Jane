import { describe, expect, it } from "vitest";
import { EVERY_DECISION as EVERY, mark } from "./__fixtures__/every-decision";
import * as choices from "./choices";
import { assertDecision, EVENT_KIND, modelCode, type Decision } from "./decisions";
import { CASE_EVENT_TYPES } from "./transition";

// What a decision record may hold, and that every choice the engine describes is one it can keep.

const plain: Decision = {
  point: "timer",
  options: [
    { code: "follow_up", open: true, blockedBy: null },
    { code: "team", open: false, blockedBy: "follow_ups_left" },
  ],
  chosen: "follow_up",
  why: ["follow_ups_left"],
  by: "code",
  facts: { sentSoFar: 1, limit: 2, factsAsked: ["card_last4"], chargedOn: "2027-01-02" },
  ai: null,
};

describe("what a decision record may hold", () => {
  it("takes codes, ids, whole-number figures and days", () => {
    expect(() => assertDecision(plain)).not.toThrow();
  });

  it.each([
    ["a sentence", "They said no by email"],
    ["an address", "alex@example.com"],
    ["a card number", "4111111111111111"],
    ["a phone number", "555-123-4567"],
    ["a long string", "a".repeat(65)],
    ["a fraction", 0.3],
  ])("refuses %s anywhere in it, without repeating it", (_, value) => {
    const spoiled: Decision[] = [
      { ...plain, facts: { note: value as string } },
      { ...plain, facts: { list: [value as string] } },
      { ...plain, why: [value as string] },
      {
        ...plain,
        options: [...plain.options, { code: "x", open: false, blockedBy: value as string }],
      },
      {
        ...plain,
        ai: {
          model: value as string,
          ms: 1,
          inputTokens: null,
          outputTokens: null,
          passed: [],
          failed: [],
          used: false,
        },
      },
    ];
    for (const decision of spoiled) {
      expect(() => assertDecision(decision)).toThrow(/ids, codes and figures only \(decision\./);
      expect(() => assertDecision(decision)).not.toThrow(String(value));
    }
  });

  it("refuses a choice that was ruled out, or that wasn't an option", () => {
    expect(() => assertDecision({ ...plain, chosen: "team" })).toThrow("one of its open options");
    expect(() => assertDecision({ ...plain, chosen: "wait" })).toThrow("one of its open options");
  });

  it("keeps a model's id as a code", () => {
    expect(modelCode("claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(modelCode("us.anthropic/claude[1m]")).toBe("us.anthropic-claude-1m-");
    expect(modelCode("1234567890")).toBe("unknown");
  });

  it("says of every event whether it is a choice", () => {
    expect(Object.keys(EVENT_KIND).sort()).toEqual([...CASE_EVENT_TYPES].sort());
  });
});

describe("every choice the engine describes", () => {
  it.each(EVERY.map((d) => [`${d.point}: ${d.chosen}`, d] as const))(
    "%s can be kept, with its reason and a rule for each way ruled out",
    (_, decision) => {
      expect(() => assertDecision(decision)).not.toThrow();
      expect(decision.why.length).toBeGreaterThan(0);
      for (const option of decision.options) {
        expect(option.open, option.code).toBe(option.blockedBy === null);
      }
      expect(new Set(decision.options.map((o) => o.code)).size).toBe(decision.options.length);
    },
  );

  it("rounds a figure that isn't whole, so a record never stops a case", () => {
    const d = choices.switchSeen({ yearlySavingCents: 9_599.6, share: Number.NaN });
    expect(d.facts).toEqual({ yearlySavingCents: 9_600, share: null });
  });

  it("puts a hand-off's own code first among its reasons", () => {
    expect(choices.toTeam("email", "no_support_email").why[0]).toBe("no_support_email");
    expect(choices.sendMark("ask_a_person", mark).why[0]).toBe("send_unknown");
    expect(choices.timer(2, 2, "team").why[0]).toBe("no_reply");
  });
});

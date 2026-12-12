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

describe("a record says nothing untrue", () => {
  const blocked = (d: Decision) =>
    Object.fromEntries(d.options.filter((o) => !o.open).map((o) => [o.code, o.blockedBy]));

  it("doesn't say a yes was given in the app for a source that isn't held", () => {
    for (const source of ["auto", "card", "plan", "chat"] as const) {
      const d = choices.takeOn(source, 0);
      expect(d.why).toEqual(["no_hold_for_this_source"]);
      expect(blocked(d)).toEqual({ hold: "no_hold_for_this_source" });
    }
    expect(blocked(choices.takeOn("link", 1))).toEqual({ start_now: "approved_outside_app" });
    expect(blocked(choices.takeOn("rule", 24))).toEqual({ start_now: "approved_by_a_rule" });
    expect(blocked(choices.takeOn("auto", 3))).toEqual({ start_now: "this_source_is_held" });
  });

  const call: choices.CallFacts = {
    heard: "lowered",
    monthlyCents: 8_000,
    newMonthlyCents: null,
    acceptsSimpleOffers: false,
    withinTheirLimit: false,
    lowestBelievedPercent: 30,
  };

  it("keeps a call that said lowered, with no lower price, from being 'not what was heard'", () => {
    const d = choices.callRead("unclear", call);
    expect(d.why).toEqual(["price_missing_or_not_lower"]);
    expect(blocked(d).lowered).toBe("price_missing_or_not_lower");
    expect(blocked(d).refused).toBe("not_what_was_heard");
    // A call that was unclear in itself is still that.
    const plain = choices.callRead("unclear", { ...call, heard: "refused" });
    expect(plain.why).toEqual(["not_understood"]);
    expect(blocked(plain).lowered).toBe("not_what_was_heard");
  });

  it("rules out the person's own cancel only for what is true of it", () => {
    for (const why of ["email_off", "no_company", "dispute"] as const) {
      const d = choices.toTeam("email", why);
      expect(blocked(d)).toMatchObject({ email: why, own_cancel: "not_weighed_yet" });
    }
    expect(blocked(choices.toTeam("email", "no_support_email"))).toMatchObject({
      email: "no_support_email",
      own_cancel: "does_not_apply",
    });
    expect(blocked(choices.toTeam("email", "real_account")).own_cancel).toBe("real_account");
    // A phone request has no such way at all.
    expect(blocked(choices.toTeam("call", "calls_off")).own_cancel).toBe("handled_by_phone");
    expect(blocked(choices.goAhead("email")).own_cancel).toBe("does_not_apply");
  });

  it("says why a saving wasn't called done from how it stood before", () => {
    const facts = { cents: 100, graceDays: 45 };
    expect(blocked(choices.savingChecked("not_seen", { ...facts, before: "verified" })).done).toBe(
      "marked_as_not_showing",
    );
    expect(blocked(choices.savingChecked("not_seen", { ...facts, before: "held" })).done).toBe(
      "marked_as_not_showing",
    );
    expect(blocked(choices.savingChecked("not_seen", { ...facts, before: "none" })).done).toBe(
      "it_never_showed",
    );
    expect(blocked(choices.savingChecked("done", { ...facts, before: "held" })).not_seen).toBe(
      "not_marked_as_not_showing",
    );
    expect(choices.savingChecked("done", { ...facts, before: "none" }).facts.before).toBe("none");
  });

  it("says an earlier try covered by the same key was in doubt, when a send was skipped", () => {
    const facts: choices.MarkFacts = {
      send: "request",
      via: "resend",
      earlierTries: 1,
      refusedTries: 0,
    };
    expect(blocked(choices.sendMark("skip", facts))).toMatchObject({
      record: "no_earlier_try_in_doubt",
      ask_a_person: "no_earlier_try_in_doubt",
    });
    expect(blocked(choices.sendMark("skip", facts, { sameKeyStillGood: true }))).toMatchObject({
      record: "same_key_still_good",
      ask_a_person: "same_key_still_good",
    });
  });

  it("stores the rules as the decider of what follows a question, and the reader as the reader", () => {
    const ai = {
      model: "claude-opus-5-5",
      ms: 900,
      inputTokens: 400,
      outputTokens: 40,
      passed: ["answered"],
      failed: [],
      used: true,
    };
    const byAi = { source: "llm" as const, ai };
    const question = {
      asked: "facts" as const,
      factsAsked: ["card_last4"],
      knowsThem: true,
      answersSoFar: 0,
      answerLimit: 2,
    };
    for (const next of ["answer", "ask", "never_share"] as const) {
      const d = choices.readQuestion(byAi, next, question);
      expect(d.by).toBe("code");
      expect(d.ai).toEqual(ai);
      expect(d.why).toContain("read_by_ai");
    }
    for (const outcome of ["done", "refused", "needs_person", "unclear"] as const) {
      expect(choices.readPlain(byAi, outcome).by).toBe("ai");
    }
    expect(choices.readPlain({ source: "rules", ai: null }, "done").by).toBe("code");
  });
});

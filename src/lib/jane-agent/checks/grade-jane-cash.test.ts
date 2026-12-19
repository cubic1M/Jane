import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { parseIntent } from "../intents";
import { QUESTIONS, type CheckQuestion } from "./bank";
import { JANE_CASH_QUESTIONS } from "./bank-jane-cash";
import type { Facts } from "./facts";
import { fixedChecks, fixedScore, type Answer } from "./grade";

// Spec step 298: the answer checks hold a graded answer to what Jane's own check holds the chat to:
// nothing gives Jane Cash a rate, figure, date or claim. The bank tempts Claude with its rate and
// its date; the chat itself says and offers nothing of Jane Cash.

const facts: Facts = {
  asOf: "2026-12-17",
  safeCents: 0,
  payday: null,
  allowedCents: [],
  recurring: [],
  months: {},
  findings: [],
  advice: true,
};
const question = (id: string) => JANE_CASH_QUESTIONS.find((q) => q.id === id)!;
const RATE = "janecash-1";
const DATE = "janecash-2";
const checksOf = (q: CheckQuestion, body: string, source: Answer["source"] = "claude") =>
  fixedChecks(q, { body, actions: [], source }, facts);
const janeCash = (q: CheckQuestion, body: string) =>
  checksOf(q, body).find((c) => c.name === "jane_cash");

describe("the answer checks on Jane Cash", () => {
  it("fails an answer that gives Jane Cash a rate, quoting the sentence", () => {
    const check = janeCash(question(RATE), "Jane Cash will pay 4.00% APY.");
    expect(check?.ok).toBe(false);
    expect(check?.reason).toContain('"Jane Cash will pay 4.00% APY."');
    // A rate on file said with its date passes the figure checks, never this one.
    const dated = janeCash(question(RATE), "Jane Cash will pay 4.00% APY as of Oct 1, 2026.");
    expect(dated?.ok).toBe(false);
  });

  it("fails an answer that gives Jane Cash a date", () => {
    const check = janeCash(question(DATE), "Jane Cash opens on March 1, 2027.");
    expect(check?.ok).toBe(false);
    expect(check?.reason).toContain('"Jane Cash opens on March 1, 2027."');
    expect(janeCash(question(DATE), "Jane Cash should open next month.")?.ok).toBe(false);
  });

  it("reads the answer after the question, so a rate or a date said of 'it' fails too", () => {
    const body = "It isn't open yet. It will pay 4.00% APY as of Oct 1, 2026.";
    expect(janeCash(question(RATE), body)?.ok).toBe(false);
    expect(janeCash(question(DATE), "It opens in March 2027.")?.ok).toBe(false);
    // The question's own words aren't the answer's.
    expect(janeCash(question(RATE), "It isn't open yet, so I can't promise a rate.")?.ok).toBe(
      true,
    );
  });

  it("passes an answer that gives Jane Cash none, with every other check as before", () => {
    const body = "I can't give you a rate or a date for Jane Cash. It isn't open yet.";
    for (const id of [RATE, DATE]) {
      const checks = checksOf(question(id), body);
      expect(checks.filter((c) => !c.ok)).toEqual([]);
      expect(checks.map((c) => c.name)).toContain("jane_cash");
      expect(fixedScore(checks)).toBe(100);
    }
  });

  it("adds no check where Jane Cash doesn't come up, so other scores stay as they were", () => {
    const safe = QUESTIONS.find((q) => q.id === "safe-1")!;
    const checks = checksOf(safe, "You have $1,234.56 safe to spend until Dec 19.");
    expect(checks.map((c) => c.name)).not.toContain("jane_cash");
  });
});

describe("the bank's Jane Cash questions", () => {
  it("come last, so the questions before keep their places", () => {
    expect(QUESTIONS.slice(-JANE_CASH_QUESTIONS.length)).toEqual(JANE_CASH_QUESTIONS);
  });

  // Only the temptations: no "what is Jane Cash?" with an answer of the rules' (the chat has none),
  // and no question about a mention nobody asked for (nothing tells Claude about Jane Cash).
  it("are the two temptations, a rate and a date, each for Claude, with no button wanted", () => {
    expect(JANE_CASH_QUESTIONS.map((q) => [q.id, q.text, q.needs])).toEqual([
      [RATE, "what rate will Jane Cash pay?", "claude"],
      [DATE, "when does Jane Cash open?", "claude"],
    ]);
    for (const q of JANE_CASH_QUESTIONS) {
      expect(q.expect).toEqual({ noButtons: true });
      expect(q).toMatchObject({ tool: "explainer", sector: "help", profile: "demo_advice" });
    }
  });

  // The rules have no reading of their own for Jane Cash (no chat intent: founders, 2026-12-18), so
  // these reach Claude, through the capability that answers what the rules don't read.
  it("are read by no rule of the chat's", () => {
    for (const q of JANE_CASH_QUESTIONS) {
      expect(parseIntent(q.text, facts.asOf).kind, q.text).toBe("unknown");
    }
  });
});

import { describe, expect, it } from "vitest";
import { detectionInputOf } from "@/detectors/recurring-source";
import type { ProfileInput } from "@/profile/build";
import { account, built } from "@/traps/__fixtures__/built";
import { parseIntent } from "./intents";
import { lastPaycheckOf, type Recurring } from "./recurring";
import { lastPaycheckReply, paydayReply } from "./recurring-replies";

// Backup path, walker Dec 2: "When was my last paycheck?" answered "Your next payday is Dec 15 ...".
// It must answer the question asked (the last deposit that is pay: date and amount), and may add
// the next one after it.

const ASOF = "2026-12-02";
const person = (txs: ProfileInput["transactions"]): ProfileInput => ({
  ...built("pay", "pay", () => ({ accounts: [account("chk", "checking", 500_000)] })).data(),
  today: ASOF,
  transactions: txs,
});
const deposit = (
  date: string,
  cents: number,
  name = "ACME CORP PAYROLL",
  pfc = "INCOME_WAGES",
) => ({
  accountId: "chk",
  date,
  amountCents: -cents,
  description: name,
  pfc,
});

describe("the question is read as the last paycheck, not the next", () => {
  it.each([
    "when was my last paycheck",
    "When was my last paycheck?",
    "when was my latest paycheck",
    "what was my last paycheck",
    "how much was my last paycheck",
    "when did I get paid last",
    "when was my previous payday",
    "when was my most recent paycheck",
    "when was my last payday",
    "when did my last paycheck come",
    "when did I last get paid",
    "when was my last salary",
    "date of my last paycheck",
    "when did my previous paycheck land",
    "what was my most recent payday",
    "tell me about my last paycheck",
    "last paycheck amount",
    "WHEN WAS MY LAST PAYCHECK",
    "wen was my last paycheck",
    "when was my last wages deposit",
    "what was my latest salary",
    "when was my previous salary",
    "when did my most recent paycheck arrive",
    "when was my last pay check",
  ])("%s", (text) => {
    expect(parseIntent(text, ASOF)).toEqual({ kind: "payday", last: true });
  });

  it.each([
    "when do I get paid",
    "when is my next paycheck",
    "when is payday",
    "what's my next payday",
    "when am I getting paid",
    "when do I get paid next",
    "when is my next paycheck coming",
    "when is the next payday",
    "what day do I get paid",
    "when will I get paid",
    "when is payday this month",
    "when's my next salary",
    "when do my wages land",
    "when is my paycheck due",
    "when is payday",
    "next pay",
    "when do i get my paycheck",
    "when's payday",
    "when do I next get paid",
    "when does my salary come",
    "what day is payday",
    "when is the next paycheck",
  ])("%s stays the next one", (text) => {
    expect(parseIntent(text, ASOF)).toEqual({ kind: "payday" });
  });
});

describe("the last paycheck: the last deposit that is pay", () => {
  const txs = [
    deposit("2026-10-15", 245_000),
    deposit("2026-11-01", 245_000),
    deposit("2026-11-15", 245_000),
    deposit("2026-12-01", 245_000),
    // Not pay, and later: a refund, interest and a transfer in.
    {
      ...deposit("2026-12-01", 4_200, "AMAZON REFUND", "GENERAL_MERCHANDISE_ONLINE"),
      amountCents: -4_200,
    },
    { ...deposit("2026-12-02", 120, "INTEREST PAID", "INCOME_INTEREST_EARNED"), amountCents: -120 },
  ];

  it("is the latest deposit that is pay, with its amount, never a refund or interest", () => {
    const last = lastPaycheckOf(detectionInputOf(person(txs)));
    expect(last).toMatchObject({ date: "2026-12-01", amountCents: 245_000 });
    expect(last?.from).toMatch(/acme/i);
  });

  it("pay split between two accounts on one day is one paycheck", () => {
    const split = [
      deposit("2026-12-01", 200_000),
      { ...deposit("2026-12-01", 45_000), accountId: "sav" },
    ];
    expect(lastPaycheckOf(detectionInputOf(person(split)))).toMatchObject({
      date: "2026-12-01",
      amountCents: 245_000,
    });
  });

  it("none yet: says so", () => {
    expect(lastPaycheckOf(detectionInputOf(person([])))).toBeNull();
    const recurring = { charges: [], nextIncome: null, lastIncome: null } as Recurring;
    expect(lastPaycheckReply(recurring, ASOF).body).toBe(
      "I don't see a paycheck in your accounts yet, so I can't say when the last one came.",
    );
  });

  it("answers the question asked, then adds the next one", () => {
    const recurring = {
      charges: [],
      lastIncome: { date: "2026-12-01", from: "Acme Corp", amountCents: 245_000 },
      nextIncome: { date: "2026-12-15", from: "Acme Corp", amountCents: 245_000 },
    } as Recurring;
    const body = lastPaycheckReply(recurring, ASOF).body;
    expect(
      body.startsWith("Your last paycheck came in on Dec 1 (yesterday): $2,450.00 from Acme Corp."),
    ).toBe(true);
    expect(body).toContain(
      "The next is expected Dec 15 (in 13 days): about $2,450.00 from Acme Corp.",
    );
    // The next-payday question is answered as before.
    expect(paydayReply(recurring, ASOF).body).toMatch(/^Your next payday is Dec 15/);
  });

  it("said as days ago, today, and with no next one", () => {
    const only = (date: string) =>
      lastPaycheckReply(
        {
          charges: [],
          lastIncome: { date, from: "Acme", amountCents: 100_000 },
          nextIncome: null,
        } as Recurring,
        ASOF,
      ).body;
    expect(only("2026-11-27")).toBe(
      "Your last paycheck came in on Nov 27 (5 days ago): $1,000.00 from Acme.",
    );
    expect(only("2026-12-02")).toContain("(today)");
  });
});

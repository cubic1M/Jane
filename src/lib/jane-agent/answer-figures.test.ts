import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/investments/cash", () => ({ loadCash: vi.fn() }));

import { loadCash } from "@/lib/investments/cash";
import { calculate } from "./calculate";
import { pageDatesInJson, pageDatesInProse } from "./answer-dates";
import { FigureLedger } from "./figure-ledger";
import { runInvestmentTool } from "./investments/tools-run";

// The five things a live spot check found in the chat's answers (founder plan step 2): figures no
// page has, an assumed savings rate, dates written year-month-day. Built from the shape the
// cash_plan tool really returns (the mock below is that tool's output for the sample person).

const NOW = new Date("2026-12-02T12:00:00Z");

// What cash_plan returns for the sample person: every figure of the spot check's Q3 is in it.
const CASH_PLAN = JSON.stringify({
  ratesAsOf: "2026-10-01",
  places: [
    { name: "Demo Checking", kind: "checking", balance: "$5,320.75", ratePercent: 0.07 },
    { name: "Demo Savings", kind: "savings", balance: "$6,400.00", ratePercent: 0.39 },
  ],
  monthlySpending: "$3,776.76",
  emergencyFund: "$22,660.56",
  emergencyFundFrom: "6 months of your own average spending",
  homes: [
    { name: "High-yield savings", ratePercent: 4, daysToReach: 2 },
    { name: "Money market fund", ratePercent: 4.2, daysToReach: 1 },
  ],
  plan: {
    earnsNowAYear: "$28.68",
    wouldEarnAYear: "$320.40",
    moves: [{ from: "Demo Checking", to: "Demo Savings", amount: "$1,543.99", moreAYear: "$4.94" }],
  },
});

const ledgerWith = (...results: string[]) => {
  const ledger = new FigureLedger({ realAccount: true });
  results.forEach((r) => ledger.addToolResult(r));
  return ledger;
};
const kinds = (ledger: FigureLedger, answer: string) =>
  ledger.problems(answer, NOW).map((p) => p.kind);

describe("1. a figure on no page: where it came from decides what the answer must say", () => {
  it("the spot check's Q3 figures are all returned by the cash_plan tool: nothing to change", () => {
    const ledger = ledgerWith(CASH_PLAN);
    for (const figure of ["$28.68", "$3,776.76", "$320.40", "$22,660.56", "$1,543.99", "$4.94"]) {
      expect(kinds(ledger, `Your cash plan has ${figure}.`)).not.toContain("estimate_not_labelled");
    }
  });

  const CALC_INPUT = { operation: "percent_of", basis: "idle cash", percent: 4, amount: 8010 };
  const calc = () => {
    const ledger = ledgerWith(
      JSON.stringify({
        ratesAsOf: "2026-10-01",
        idleCash: "$8,010.00",
        homes: [{ name: "High-yield savings", ratePercent: 4 }],
      }),
    );
    const result = calculate(CALC_INPUT);
    if (!result.ok) throw new Error("calc");
    ledger.addCalculation(
      CALC_INPUT,
      JSON.stringify({ result: `$${(result.cents.result / 100).toFixed(2)}`, note: result.note }),
    );
    return ledger;
  };

  it("a worked-out figure said as plain fact is stopped, with how to say it", () => {
    const ledger = calc();
    const problems = ledger.problems(
      "The $8,010.00 would earn $320.40 a year at 4% as of Oct 1, 2026.",
      NOW,
    );
    expect(problems.map((p) => p.kind)).toEqual(["estimate_not_labelled"]);
    expect(problems[0].why).toMatch(/about \$320 a year: \$8,000 at 4%/);
  });

  it("said as an estimate with the working in the same sentence, it passes", () => {
    expect(
      kinds(calc(), "That could earn about $320.40 a year: $8,010.00 at 4% as of Oct 1, 2026."),
    ).toEqual([]);
  });

  it("an estimate without its working, or the working without the word, is stopped", () => {
    expect(kinds(calc(), "That could earn about $320.40 a year.")).toContain(
      "estimate_not_labelled",
    );
    expect(kinds(calc(), "At 4% as of Oct 1, 2026, $8,010.00 earns $320.40 a year.")).toContain(
      "estimate_not_labelled",
    );
  });

  it("a figure a tool also gave is the tool's: no label is asked", () => {
    const ledger = ledgerWith(JSON.stringify({ wouldEarnAYear: "$320.40" }));
    ledger.addCalculation(
      { operation: "percent_of", basis: "x", percent: 4, amount: 8010 },
      JSON.stringify({ result: "$320.40" }),
    );
    expect(kinds(ledger, "It would earn $320.40 a year.")).toEqual([]);
  });

  it("exact arithmetic on given figures (twelve months, a sum, a difference) needs no label", () => {
    const ledger = ledgerWith(JSON.stringify({ netflix: "$15.49", adobe: "$59.99" }));
    ledger.addCalculation(
      { operation: "per_year", basis: "netflix", amount: 15.49 },
      JSON.stringify({ result: "$185.88", note: "Twelve months of it." }),
    );
    ledger.addCalculation(
      { operation: "sum", basis: "both", amounts: [15.49, 59.99] },
      JSON.stringify({ result: "$75.48", note: "The sum of 2 amounts." }),
    );
    expect(kinds(ledger, "Netflix is $15.49 a month, $185.88 a year.")).toEqual([]);
    expect(kinds(ledger, "Both together are $75.48 a month.")).toEqual([]);
  });

  it("a figure worked on a worked-out figure is still an estimate", () => {
    const ledger = calc();
    ledger.addCalculation(
      { operation: "difference", basis: "gain", amount: 320.4, other_amount: 28.68 },
      JSON.stringify({ result: "$291.72" }),
    );
    expect(kinds(ledger, "That is $291.72 more a year.")).toContain("estimate_not_labelled");
  });
});

describe("2. a savings rate comes from a tool, with its date, or there is none", () => {
  it("high-yield savings 'at about 4%' with no tool's rate is stopped, and no rate is worked on", () => {
    const empty = new FigureLedger({ realAccount: true });
    expect(kinds(empty, "A high-yield savings account at about 4% would earn more.")).toContain(
      "rate_no_source",
    );
    expect(empty.ratesNotOnFile({ operation: "percent_of", percent: 4, amount: 8010 }, [])).toEqual(
      [4],
    );
  });

  it("with the tool's rate, it must be said with the day Jane set it", () => {
    const ledger = ledgerWith(CASH_PLAN);
    const said = "A high-yield savings account pays about 4% as of Oct 1, 2026.";
    expect(kinds(ledger, said)).toEqual([]);
    const undated = ledger.problems("A high-yield savings account pays about 4%.", NOW);
    expect(undated.map((p) => p.kind)).toEqual(["rate_no_date"]);
    expect(undated[0].why).toMatch(/Oct 1, 2026/);
    // Month and year alone is the date too.
    expect(kinds(ledger, "A high-yield savings account pays about 4% as of Oct 2026.")).toEqual([]);
  });

  it("the person's own account rates and a loan's APR need no date and are not market rates", () => {
    const ledger = ledgerWith(
      CASH_PLAN,
      JSON.stringify({ debts: [{ card: "Chase", apr: "19.99%" }] }),
    );
    expect(kinds(ledger, "Your savings earn 0.39% and your checking 0.07%.")).toEqual([]);
    expect(kinds(ledger, "The Chase card charges 19.99%.")).toEqual([]);
  });

  it("a rate the person gave is theirs to use", () => {
    const ledger = new FigureLedger({ realAccount: true });
    ledger.addTheirWords("my online savings account pays 4.5%");
    expect(kinds(ledger, "Your high-yield savings at 4.5% earns more than checking.")).toEqual([]);
    expect(ledger.ratesNotOnFile({ percent: 4.5 }, [])).toEqual([]);
  });

  it("a rule of thumb in Jane's own instructions is not a market rate", () => {
    const ledger = new FigureLedger({ realAccount: true });
    ledger.addRulesOfThumb("The usual starting point is the 4% rule.");
    expect(kinds(ledger, "A high-yield savings account at 4% would earn more.")).toContain(
      "rate_no_source",
    );
  });
});

describe("3. dates read the way the pages write them", () => {
  it.each([
    [
      "My data runs from 2025-12-01 to 2026-11-28.",
      "My data runs from Dec 1, 2025 to Nov 28, 2026.",
    ],
    ["Safe to spend until 2026-10-30.", "Safe to spend until Oct 30, 2026."],
    ["Rates were set 2026-10-01.", "Rates were set Oct 1, 2026."],
    ["In 2026-05 you spent less.", "In May 2026 you spent less."],
    ["(2026-01-09)", "(Jan 9, 2026)"],
    ["2026-12-31,2027-01-01", "Dec 31, 2026,Jan 1, 2027"],
  ])("%s", (raw, shown) => {
    expect(pageDatesInProse(raw)).toBe(shown);
  });

  it("leaves what is not a date alone", () => {
    for (const text of [
      "Order 2026-13-45 shipped.",
      "Ref 12026-12-01x",
      "Call 1-800-555-0100.",
      "Account ····0006",
      "2026-12-01T10:00:00Z",
    ]) {
      expect(pageDatesInProse(text)).toBe(text);
    }
  });

  it("no year-month-day survives in a tool result sent to Claude", () => {
    const raw = JSON.stringify({
      until: "2026-10-30",
      rows: [{ on: "2026-11-02", month: "2026-11" }],
    });
    expect(/\d{4}-\d{2}-\d{2}/.test(pageDatesInJson(raw))).toBe(false);
    expect(pageDatesInJson(raw)).toContain("Oct 30, 2026");
  });
});

describe("cash_plan says how the emergency fund was sized, not a flat '3 months'", () => {
  it("passes the cash page's own basis through", async () => {
    vi.mocked(loadCash).mockResolvedValue({
      advice: false,
      places: [],
      monthlySpendingCents: 377_676,
      emergencyTargetCents: 2_266_056,
      emergencyFromGoal: false,
      emergencyBasis: "6 months of your own average spending",
      plan: null,
    } as never);
    const out = await runInvestmentTool(
      "u1",
      "cash_plan",
      {},
      { client: {} as PrismaClient, now: NOW },
    );
    const body = JSON.parse(out.content) as { emergencyFund: string; emergencyFundFrom: string };
    expect(body.emergencyFund).toBe("$22,660.56");
    expect(body.emergencyFundFrom).toBe("6 months of your own average spending");
    expect(out.content).not.toMatch(/3 months/);
  });
});

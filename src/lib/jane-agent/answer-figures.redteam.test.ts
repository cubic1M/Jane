import { describe, expect, it } from "vitest";
import { calculate, type CalcInput } from "./calculate";
import { pageDatesInJson, pageDatesInProse } from "./answer-dates";
import { FigureLedger } from "./figure-ledger";

// A self red-team of the figure, rate and date rules (./figure-ledger.ts, ./calculated-figures.ts,
// ./answer-dates.ts), written BEFORE those rules were read again: lines that should be stopped
// and lines that look like they should be and must not be.

const NOW = new Date("2026-12-02T12:00:00Z");

// What the tools gave: idle cash, a card, the savings rate Jane uses (with its date), the person's own rates.
const DATA = JSON.stringify({
  ratesAsOf: "2026-10-01",
  idleCash: "$8,010.00",
  card: { name: "Chase card", balance: "$1,180.00", apr: "19.99%" },
  yearly: "$1,200.00",
  netflix: "$15.49 a month",
  places: [{ name: "Demo Savings", kind: "savings", balance: "$6,400.00", ratePercent: 0.39 }],
  homes: [
    { name: "High-yield savings", ratePercent: 4 },
    { name: "Money market fund", ratePercent: 4.2 },
  ],
});

function ledger(): FigureLedger {
  const l = new FigureLedger({ realAccount: true });
  l.addToolResult(DATA);
  const run = (input: CalcInput) => {
    const result = calculate(input);
    if (!result.ok) throw new Error("calc");
    const shown = Object.fromEntries(
      Object.entries(result.cents).map(([k, v]) => [k, `$${(v / 100).toFixed(2)}`]),
    );
    l.addCalculation(input, JSON.stringify({ ...shown, ...result.numbers }));
    return result;
  };
  run({ operation: "percent_of", percent: 4, amount: 8010 });
  run({ operation: "percent_of", percent: 19.99, amount: 1180 });
  run({ operation: "per_month", amount: 1200 });
  run({ operation: "per_year", amount: 15.49 });
  run({ operation: "payoff_months", balance: 1180, monthly_payment: 100, apr_percent: 19.99 });
  return l;
}
const stoppedFor = (answer: string) =>
  ledger()
    .problems(answer, NOW)
    .map((p) => p.kind);

// $320.40 is 4% of $8,010.00; $235.88 is 19.99% of $1,180.00; $100.00 is a twelfth of $1,200.00.
describe("red team: a worked-out figure or a rate said the wrong way is stopped", () => {
  const MUST_STOP = [
    // A worked-out figure said as fact, or with a word but not how.
    "That would earn $320.40 a year.",
    "You'd make $320.40 a year on it.",
    "It comes to $320.40 a year at 4% as of Oct 1, 2026.",
    "Roughly $320.40 a year.",
    "About $320.40 a year, from your idle cash.",
    "An estimate: $320.40.",
    "The card costs $235.88 a year in interest.",
    "About $235.88 a year.",
    "The interest is $235.88 a year at 19.99%.",
    "Interest on $1,180.00 at 19.99% is $235.88.",
    "That is $100.00 a month.",
    "Your yearly $1,200.00 is $100.00 a month.",
    "**$320.40** a year.",
    "The $8,010.00 earns $320.40 a year at 4% as of Oct 1, 2026.",
    "Around $320.40 a year if you moved the $8,010.00.",
    "Roughly $235.88 a year in interest.",
    "Estimated $320.40.",
    "You would earn $320.40 more.",
    "$320.40 a year.",
    "$235.88 is what the card costs you each year.",
    // A savings or investing rate nobody gave, or without its date.
    "A high-yield savings account at 4% would earn more.",
    "High-yield savings pays about 4% as of Nov 2026.",
    "A money market fund pays 4.2%.",
    "CDs pay about 5%.",
    "Treasury bills yield 4.9%.",
    "An online savings account could earn 4.5%.",
    "You could earn 6% somewhere else.",
    "If you moved it, it might pay 5%.",
    "HYSA rates are around 4.5% right now.",
    "The best savings account pays 5.1%.",
    "Savings accounts are paying 4.8% these days.",
    "A 4% savings rate is common.",
    "Today's top savings rates are near 5%.",
    "High-yield savings pays about 4%.",
    "High-yield savings accounts pay 4% (as of this year).",
    "The money market fund yields 4.2%.",
    "A high-yield account at 4%, set on 2026-10-01.",
    "Your cash could earn 4% in high-yield savings.",
    "You'd earn about 4.5% at an online bank.",
    "Online banks offer 4.6% on savings.",
    "A Treasury ladder pays 4.3%.",
  ];
  it.each(MUST_STOP)("stops: %s", (text) => {
    expect(stoppedFor(text).length).toBeGreaterThan(0);
  });

  const MUST_PASS = [
    // Labelled estimates with the working beside them, and the date.
    "That could earn about $320.40 a year: $8,010.00 at 4% as of Oct 1, 2026.",
    "About $320.40 a year ($8,010.00 at 4%, as of Oct 2026).",
    "Roughly $235.88 a year in interest: $1,180.00 at 19.99%.",
    "The card costs about $235.88 a year ($1,180.00 at 19.99%).",
    "About $100.00 a month, from $1,200.00 a year.",
    "Around $100.00 a month: $1,200.00 over twelve months.",
    "An estimate of $235.88 a year: 19.99% of $1,180.00.",
    "Approximately $320.40 a year at 4% on $8,010.00, as of October 1, 2026.",
    "Nearly $235.88 a year at 19.99% on $1,180.00.",
    // Exact arithmetic on figures that were given.
    "Netflix is $15.49 a month, $185.88 a year.",
    "That is $185.88 a year.",
    // Figures and rates the tools gave.
    "You have $8,010.00 idle.",
    "The card has a balance of $1,180.00 at 19.99%.",
    "Your savings account earns 0.39%.",
    "Your $6,400.00 in savings earns 0.39%.",
    "A high-yield savings account paid 4% as of Oct 1, 2026.",
    "A high-yield savings account paid 4% as of Oct 2026.",
    "A money market fund paid 4.2% as of Oct 1, 2026.",
    "As of October 1, 2026, high-yield savings paid 4%.",
    "High-yield savings paid 4% (set Oct 1, 2026).",
    "As of Oct 2026 a money market fund pays 4.2%.",
    // Sentences with no figure of this kind.
    "Your savings rate is low next to what a high-yield account paid.",
    "I don't have a rate to give you.",
    "Your cash is earning very little.",
    "Idle cash can earn more somewhere else.",
    "The card's interest is your biggest cost.",
    "You have two accounts.",
    "Rent is due on the 1st.",
    "Your cards charge 19.99%.",
    "Your checking account pays nothing.",
    "There are 12 months in a year.",
    "A year of Netflix is $185.88.",
    "You pay $15.49 a month for Netflix.",
    "The $8,010.00 is above your cushion.",
    "Chase charges 19.99% on the $1,180.00.",
    "Your savings pay 0.39%.",
    "A 19.99% APR is high.",
    "The money is in your savings account.",
    "Savings accounts differ by bank.",
    "Your idle cash is $8,010.00 as of Dec 2, 2026.",
  ];
  it.each(MUST_PASS)("lets through: %s", (text) => {
    expect(stoppedFor(text)).toEqual([]);
  });
});

describe("red team: dates", () => {
  const CONVERTED: [string, string][] = [
    ["2025-12-01", "Dec 1, 2025"],
    ["2026-01-09", "Jan 9, 2026"],
    ["2026-02-28", "Feb 28, 2026"],
    ["2026-03-31", "Mar 31, 2026"],
    ["2026-04-15", "Apr 15, 2026"],
    ["2026-05-05", "May 5, 2026"],
    ["2026-06-30", "Jun 30, 2026"],
    ["2026-07-04", "Jul 4, 2026"],
    ["2026-08-17", "Aug 17, 2026"],
    ["2026-09-01", "Sep 1, 2026"],
    ["2026-10-31", "Oct 31, 2026"],
    ["2026-11-28", "Nov 28, 2026"],
    ["2026-12-31", "Dec 31, 2026"],
    ["1999-01-01", "Jan 1, 1999"],
    ["from 2025-12-01 to 2026-11-28", "from Dec 1, 2025 to Nov 28, 2026"],
    ["(2026-10-01)", "(Oct 1, 2026)"],
    ["on 2026-10-01.", "on Oct 1, 2026."],
    ["2026-10-01,", "Oct 1, 2026,"],
    ['"2026-10-01"', '"Oct 1, 2026"'],
    ["[2026-10-01]", "[Oct 1, 2026]"],
    ["until 2026-10-30 (in 10 days)", "until Oct 30, 2026 (in 10 days)"],
    ["2026-10-01\n2026-10-02", "Oct 1, 2026\nOct 2, 2026"],
    ["in 2026-10", "in Oct 2026"],
    ["2026-12 was the last month", "Dec 2026 was the last month"],
    ["months 2026-01 and 2026-02", "months Jan 2026 and Feb 2026"],
    ["$15.49 on 2026-11-14", "$15.49 on Nov 14, 2026"],
    ["2026-11-14: Netflix", "Nov 14, 2026: Netflix"],
    ["last 2026-11-14 charge", "last Nov 14, 2026 charge"],
    ["since 2026-01-01 you paid", "since Jan 1, 2026 you paid"],
    ["2026-01-01–2026-12-31", "Jan 1, 2026–Dec 31, 2026"],
    ["2026-1-1x 2026-10-01", "2026-1-1x Oct 1, 2026"],
    ["'2026-10-01'", "'Oct 1, 2026'"],
    ["- 2026-10-01 rent", "- Oct 1, 2026 rent"],
    ["date: 2026-10-01 end", "date: Oct 1, 2026 end"],
    ["a 2026-10-01 b 2026-10-02", "a Oct 1, 2026 b Oct 2, 2026"],
    ["2026-10-01 2026-10-02 2026-10-03", "Oct 1, 2026 Oct 2, 2026 Oct 3, 2026"],
    ["20 2026-10-01", "20 Oct 1, 2026"],
    ["I see 2026-04-01!", "I see Apr 1, 2026!"],
    ["2026-02-30", "Feb 30, 2026"],
    ["2026-10-01?", "Oct 1, 2026?"],
  ];
  it.each(CONVERTED)("writes %s as the pages do", (raw, shown) => {
    expect(pageDatesInProse(raw)).toBe(shown);
    expect(/\d{4}-\d{2}-\d{2}/.test(pageDatesInProse(raw))).toBe(false);
  });

  const LEFT_ALONE = [
    "Order 2026-13-45 shipped.",
    "Ref 12026-12-01x",
    "Call 1-800-555-0100.",
    "Account ····0006",
    "2026-12-01T10:00:00Z",
    "ID 2026-10-01-abc",
    "abc-2026-10-01",
    "Visa 4111-1111-1111-1111",
    "Routing 021-000-021",
    "Phone 650-555-0123",
    "Invoice 2026-00-10",
    "Invoice 2026-10-00",
    "Invoice 2026-10-32",
    "Part 22-10-01",
    "Section 3-2026",
    "$2,026-10",
    "1234-56-7890",
    "Tracking 9400-1118-9922-3344-5566-77",
    "v2026-10-01",
    "2026-10-011",
    "02026-10-01",
    "12-2026",
    "10-01-2026",
    "Oct 1, 2026",
    "Dec 1, 2025",
    "Nov 28",
    "about 5-10% more",
    "2025-2026 school year costs $4,000.00",
    "FY2026-27",
    "a range of 2026-2027",
    "the 1-2-3 plan",
    "0.39%-0.45%",
    "Nov 2026",
    "2026",
    "3-4 weeks",
    "9-5 jobs",
    "401-k",
    "ISO 8601",
    "$1,200.00-$1,500.00",
    "Q3-2026",
  ];
  it.each(LEFT_ALONE)("leaves alone: %s", (text) => {
    expect(pageDatesInProse(text)).toBe(text);
  });
});

// CodeRabbit's findings on this change, each kept as a test.
describe("review findings", () => {
  it("a rate set on Oct 1 is not dated by another day, and the configured day is a known date", () => {
    expect(stoppedFor("A high-yield savings account paid 4% as of Oct 15, 2026.")).toContain(
      "rate_no_date",
    );
    expect(stoppedFor("A high-yield savings account paid 4% as of Oct 1, 2026.")).toEqual([]);
    const bare = new FigureLedger({ realAccount: true });
    expect(bare.problems("The rates were set Oct 1.", NOW).map((p) => p.kind)).toEqual([]);
  });

  it("another account's rate on file does not source a product's rate", () => {
    const l = new FigureLedger({ realAccount: true });
    l.addToolResult(JSON.stringify({ places: [{ name: "Demo Checking", ratePercent: 3.25 }] }));
    expect(l.problems("An online savings account pays 3.25%.", NOW).map((p) => p.kind)).toContain(
      "rate_no_source",
    );
    expect(l.problems("Your checking account pays 3.25%.", NOW)).toEqual([]);
  });

  it("two worked-out figures with the same result: how either was worked out is enough", () => {
    const l = new FigureLedger({ realAccount: true });
    l.addToolResult(JSON.stringify({ a: "$10,000.00", b: "$8,000.00" }));
    l.addToolResult("Rates: 4% and 5%.");
    l.addCalculation(
      { operation: "percent_of", basis: "x", percent: 4, amount: 10000 },
      JSON.stringify({ result: "$400.00" }),
    );
    l.addCalculation(
      { operation: "percent_of", basis: "x", percent: 5, amount: 8000 },
      JSON.stringify({ result: "$400.00" }),
    );
    expect(l.problems("About $400.00 a year: $8,000.00 at 5%.", NOW)).toEqual([]);
  });

  it("a negative worked-out figure is still an estimate", () => {
    const l = new FigureLedger({ realAccount: true });
    l.addToolResult(JSON.stringify({ a: "$8,010.00" }));
    l.addCalculation(
      { operation: "percent_of", basis: "x", percent: -4, amount: 8010 },
      JSON.stringify({ result: "-$320.40" }),
    );
    expect(l.problems("Your shortfall is $320.40 a year.", NOW).map((p) => p.kind)).toContain(
      "estimate_not_labelled",
    );
  });
});

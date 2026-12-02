// Which figures in an answer the chat worked out itself (the calculate tool) rather than read from
// a tool, and what an answer must say about them. A person cannot find "$320.40 a year" on a page
// when only the calculator ever gave it, so an estimate is said to be one, with how it was worked
// out in the same sentence ("about $320.40 a year: $8,010.00 at 4%").
//
// What this can prove: a figure no tool or page gave, that the calculator did, is stated with an
// estimate word and with one of its own inputs beside it. What it cannot: that the inputs fit the
// question, or that a figure the calculator and a page both have is the page's meaning (a page's
// figure wins, so nothing is asked of it). A sum, a difference and twelve months of a figure that
// are all of figures given are exact arithmetic and need no label.

const ESTIMATE_WORD =
  /\b(?:about|around|roughly|approximately|approx|estimates?|estimated|estimating|nearly|almost|close to|ballpark|or so)\b|[~≈]/i;
const MONEY = /\$\s?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/g;
const PERCENT = /(?<![\d.,$])(\d+(?:\.\d+)?)\s?(?:%|percent\b)/gi;
// Operations whose result is a rate-based or rounded figure, not exact arithmetic on given ones.
const ESTIMATE_OPERATIONS = new Set(["percent_of", "per_month", "payoff_months"]);

type Calculation = {
  // The amounts it returned, in cents, and whether they are estimates.
  results: number[];
  estimate: boolean;
  // What went in: amounts in cents, rates in percent.
  amounts: number[];
  rates: number[];
};

export type EstimateProblem = { said: string; why: string };

const toCents = (dollars: unknown) =>
  typeof dollars === "number" && Number.isFinite(dollars)
    ? Math.round(Math.abs(dollars) * 100)
    : null;
const centsOf = (written: string) => Math.round(Number(written.replaceAll(",", "")) * 100);
const near = (said: number, whole: boolean, cents: number) =>
  whole ? Math.abs(said - cents) <= 50 : said === cents;

export class Calculations {
  private readonly list: Calculation[] = [];

  record(input: unknown, content: string, isData: (cents: number) => boolean): void {
    const given = (input ?? {}) as Record<string, unknown>;
    let returned: unknown;
    try {
      returned = JSON.parse(content);
    } catch {
      return;
    }
    const results = Object.values((returned ?? {}) as Record<string, unknown>).flatMap((v) =>
      typeof v === "string" && /^-?\$[\d,]+(?:\.\d+)?$/.test(v)
        ? [centsOf(v.replace(/^-?\$/, ""))]
        : [],
    );
    if (results.length === 0) return;
    const amounts = [
      given.amount,
      given.other_amount,
      given.balance,
      given.monthly_payment,
      ...(Array.isArray(given.amounts) ? given.amounts : []),
    ].flatMap((v) => {
      const cents = toCents(v);
      return cents === null ? [] : [cents];
    });
    const rates = [given.percent, given.apr_percent].filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v),
    );
    // Worked on a figure that was itself worked out and not given: still an estimate.
    const onEstimate = amounts.some(
      (a) => !isData(a) && this.list.some((c) => c.estimate && c.results.includes(a)),
    );
    this.list.push({
      results,
      estimate: ESTIMATE_OPERATIONS.has(String(given.operation)) || onEstimate,
      amounts,
      rates,
    });
  }

  // The figures in an answer that were worked out as estimates and not said so, or not said how.
  problems(answer: string, isData: (cents: number, whole: boolean) => boolean): EstimateProblem[] {
    const problems: EstimateProblem[] = [];
    if (this.list.length === 0) return problems;
    for (const sentence of answer.split(/(?<=[.!?])\s+|\n+/)) {
      const money = [...sentence.matchAll(MONEY)].map((m) => ({
        said: m[0].trim(),
        cents: centsOf(m[1]),
        whole: !m[1].includes("."),
      }));
      for (const figure of money) {
        if (isData(figure.cents, figure.whole)) continue;
        // Every worked-out figure that matches (4% of $10,000 and 5% of $8,000 are both $400):
        // the sentence has to say how for one of them.
        const matching = this.list.filter(
          (c) => c.estimate && c.results.some((r) => near(r, figure.whole, figure.cents)),
        );
        if (matching.length === 0) continue;
        const rates = [...sentence.matchAll(PERCENT)].map((m) => Number(m[1]));
        // How it was worked out, in the sentence: its rate when it has one, else an amount it used.
        const showsHow = matching.some((calc) =>
          calc.rates.length > 0
            ? calc.rates.some((r) => rates.some((said) => Math.abs(said - r) < 0.005))
            : calc.amounts.some((a) =>
                money.some((m) => m.cents !== figure.cents && near(a, m.whole, m.cents)),
              ),
        );
        if (!ESTIMATE_WORD.test(sentence) || !showsHow) {
          problems.push({
            said: figure.said,
            why: `${figure.said} was worked out, not read from their accounts, so it is an estimate: say "about" with it and, in the same sentence, how it was worked out (for example "about $320 a year: $8,000 at 4%")`,
          });
        }
      }
    }
    return problems;
  }
}

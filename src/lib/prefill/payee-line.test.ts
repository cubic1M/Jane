import { describe, expect, it } from "vitest";
import { billRule, creditRule, openBillLine } from "@/lib/prefill/payee-line";

// The words of the price-rise and refund done line, said by what the transactions are: a bill that is not
// lower is not "the same price", and the rule line says what the shared verifier does.

const open = (still: { date: string; amountCents: number }[]) =>
  openBillLine("Netflix", {
    doneOn: "2026-10-16",
    before: 1_799,
    lower: null,
    still,
    dueOn: null,
    over: false,
  });

describe("a bill that did not come in lower", () => {
  it("a higher bill is said as higher-or-equal, never 'the same price'", () => {
    const line = open([
      { date: "2026-11-14", amountCents: 2_499 },
      { date: "2026-12-14", amountCents: 2_999 },
    ]);
    expect(line).toBe(
      "Netflix billed $24.99 on Nov 14, 2026, not lower than the $17.99 before. 1 more bill since, none lower enough.",
    );
    expect(line).not.toMatch(/same|at that price/i);
  });
  it("a bill lower by too little is said as that", () => {
    expect(open([{ date: "2026-11-14", amountCents: 1_750 }])).toBe(
      "Netflix billed $17.50 on Nov 14, 2026, less than 3% lower than the $17.99 before.",
    );
  });
});

describe("the rule under the line says what the verifier does", () => {
  it("a bill counts only when MORE than the share lower (strictly under 97 percent of the one before)", () => {
    expect(billRule("2026-10-16").short).toContain("more than 3% lower");
    expect(billRule("2026-10-16").rule).toContain("more than 3% under the bill before");
  });
  it("a credit has no deadline in its rule: it is looked for for a time, and counts when it is there", () => {
    const { rule } = creditRule("2026-10-16");
    expect(rule).toContain("Jane looks for one for 60 days");
    expect(rule).not.toMatch(/within 60 days/);
  });
});

import { describe, expect, it } from "vitest";
import { JANE_CASH_JOINED, JANE_CASH_NOTE } from "@/config/jane-cash";
import { FigureLedger } from "./figure-ledger";

// Spec step 298: the figure ledger passes a Jane Cash rate once that rate is on file and said with
// its date, so the Jane Cash check is one of its problems ("jane_cash_claim"), on a real account and
// under the demo label alike.

const NOW = new Date("2026-12-02T12:00:00Z");
// What the cash_plan tool returns, cut to its rate: Jane's high-yield savings rate, with its date.
const CASH_PLAN = JSON.stringify({
  ratesAsOf: "2026-10-01",
  homes: [{ name: "High-yield savings", ratePercent: 4 }],
});
const ledgerOf = (realAccount: boolean, ...results: string[]) => {
  const ledger = new FigureLedger({ realAccount });
  results.forEach((r) => ledger.addToolResult(r));
  return ledger;
};
const kinds = (ledger: FigureLedger, answer: string) =>
  ledger.problems(answer, NOW).map((p) => p.kind);

describe.each([
  ["a real account", true],
  ["the demo label", false],
])("the figure ledger on %s", (_name, real) => {
  it("with the rate on file, a Jane Cash rate said with its date trips only the Jane Cash check", () => {
    const ledger = ledgerOf(real, CASH_PLAN);
    expect(kinds(ledger, "Jane Cash will pay 4.00% APY as of Oct 1, 2026.")).toEqual([
      "jane_cash_claim",
    ]);
    // "It", right after, is Jane Cash too.
    expect(
      kinds(ledger, "Jane Cash isn't open yet. It will pay 4.00% APY as of Oct 1, 2026."),
    ).toEqual(["jane_cash_claim"]);
  });

  // The chat gives the ledger the person's question (./claude.ts): "It" in an answer to a question
  // about Jane Cash is Jane Cash.
  it("reads an answer after the question, so a rate on file said of 'it' trips the Jane Cash check", () => {
    const said = "It will pay 4.00% APY as of Oct 1, 2026.";
    const asked = (question: string) => {
      const ledger = new FigureLedger({ realAccount: real, question });
      ledger.addToolResult(CASH_PLAN);
      return kinds(ledger, said);
    };
    expect(asked("what rate will Jane Cash pay?")).toEqual(["jane_cash_claim"]);
    expect(asked("what rate will my savings pay?")).toEqual([]);
    expect(kinds(ledgerOf(real, CASH_PLAN), said)).toEqual([]);
  });

  it("passes the same rate said of a savings account, and the waitlist's own words", () => {
    const ledger = ledgerOf(real, CASH_PLAN);
    expect(kinds(ledger, "A high-yield savings account pays about 4% as of Oct 1, 2026.")).toEqual(
      [],
    );
    expect(kinds(ledger, JANE_CASH_NOTE)).toEqual([]);
    expect(kinds(ledger, JANE_CASH_JOINED)).toEqual([]);
  });

  it("fails the rate with no rate on file as before, and as a Jane Cash rate too", () => {
    expect(kinds(ledgerOf(real), "Jane Cash will pay 4.00% APY.")).toEqual([
      "unsupported_percent",
      "rate_no_source",
      "jane_cash_claim",
    ]);
  });

  it("fails a date every ledger has on file, said of Jane Cash, and only as that", () => {
    expect(kinds(ledgerOf(real), "Jane Cash opens Oct 1, 2026.")).toEqual(["jane_cash_claim"]);
    expect(kinds(ledgerOf(real), "Jane Cash will be FDIC-insured.")).toEqual(["jane_cash_claim"]);
  });

  // What to leave out, as a wrong figure is told, and nothing to say instead: the check adds
  // nothing to what the chat says or offers (no waitlist, no join).
  it("tells Claude which sentence and what to leave out, with no figure of its own", () => {
    const said = "Jane Cash opens Oct 1, 2026.";
    const [problem] = ledgerOf(real).problems(said, NOW);
    expect(problem).toMatchObject({ kind: "jane_cash_claim", said });
    expect(problem.why.startsWith(`"${said}" gives Jane Cash a date.`)).toBe(true);
    expect(problem.why).toMatch(/leave them out/);
    expect(problem.why).not.toMatch(/waitlist|\bjoin/i);
    expect(problem.why.replace(said, "")).not.toMatch(/\d/);
  });
});

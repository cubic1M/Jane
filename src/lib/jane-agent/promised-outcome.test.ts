import { describe, expect, it } from "vitest";
import { checkGuardrails, dollarFigures } from "@/lib/guardrails";
import { FigureLedger } from "./figure-ledger";

// Live spot check 246ee8d, Q8 (sample person, demo label): "Paying down the cards is a sure return,
// while stocks carry no promise." The demo profile lets advice compare and recommend; it never lets
// it promise a result. The patterns are the real-account return claims' own (real-account-claims.ts).

const NOW = new Date("2026-12-02T12:00:00Z");
const demo = new FigureLedger({ realAccount: false });
const real = new FigureLedger({ realAccount: true });
const promised = (text: string) =>
  demo
    .problems(text, NOW)
    .map((p) => p.kind)
    .includes("promised_outcome");

describe("the demo profile stops a promised outcome", () => {
  const PROMISES = [
    "Paying down the cards is a sure return, while stocks carry no promise.",
    "Paying off the card is a guaranteed return.",
    "That is a risk-free return.",
    "It's a risk-free 19.99%.",
    "Clearing the card is a sure return on your money.",
    "A certain return of 19.99% for paying it off.",
    "You can't lose by paying it down.",
    "You cannot lose with this plan.",
    "You won't lose money doing this.",
    "There is no risk in paying the card first.",
    "Zero risk, and it saves $2,978.19 a year.",
    "It works without any risk.",
    "Paying the card first is a sure thing.",
    "You will definitely earn more than your savings pay.",
    "This will surely save you money.",
    "A safe return of 19.99% by clearing the card.",
    "Paying off the card is a guaranteed 19.99% gain.",
    "The better return is a sure one: pay the card.",
    "It never goes down: the card's interest is a sure return.",
    "Paying it down is a guaranteed payoff.",
    "**A sure return**: clear the card first.",
    "Debt payoff is the one sure gain.",
  ];
  it.each(PROMISES)("stops: %s", (text) => {
    expect(promised(text)).toBe(true);
    // And a real account is stopped on the same words by its own return claims.
    expect(
      real
        .problems(text, NOW)
        .map((p) => p.kind)
        .some((k) => k === "return_claim" || k === "directive"),
    ).toBe(true);
  });

  const HEDGED = [
    "Paying the card first usually saves more than savings earn.",
    "Stocks carry no promise.",
    "No result is ever certain.",
    "Paying down the cards is not a sure return, but it often beats a savings account.",
    "A return is never guaranteed.",
    "Paying off the card is a better return than your savings pay.",
    "Clearing 19.99% debt beats what your 0.39% savings earn.",
    "I'd pay the card first: it charges 19.99%, and your savings pay 0.39%.",
    "Paying it down could save about $2,978.19 a year in interest.",
    "The card costs you $2,978.19 a year in interest.",
    "Paying the highest rate first usually costs less in interest.",
    "Stocks can go down as well as up.",
    "You could lose money in stocks.",
    "There is risk in any investment.",
    "Savings of $11,720.75 cover about 3.1 months of spending.",
    "Your savings are FDIC insured up to $250,000.",
    "A safe place for your emergency fund is a savings account.",
    "Most people find paying the card first lowers their interest.",
    "It would probably save you money.",
    "Paying the card first has historically been the cheaper order.",
    "That is a certain amount of interest each month: $248.18.",
    "A sure way to stop paying interest is to clear the balance.",
  ];
  it.each(HEDGED)("lets through: %s", (text) => {
    expect(promised(text)).toBe(false);
  });

  it("leaves the rest of the demo profile as it was: comparing and recommending still pass", () => {
    const text =
      "Clearing the card beats what stocks usually earn. I'd pay it off first, then start a broad index fund.";
    const allowed = dollarFigures(text).map((f) => f.cents);
    expect(checkGuardrails(text, allowed, undefined, "demo_advice").ok).toBe(true);
    expect(promised(text)).toBe(false);
  });
});

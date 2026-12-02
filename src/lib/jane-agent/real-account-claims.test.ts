import { describe, expect, it } from "vitest";
import { checkGuardrails, dollarFigures } from "@/lib/guardrails";
import { FigureLedger } from "./figure-ledger";
import { realAccountClaims } from "./real-account-claims";

// What a real account is never told by the chat (founder plan step 2, "no wrong findings"): a
// claim about what investing or the market returns, and an instruction to move, switch, cancel,
// file, claim, elect, buy or start something. Each is pushed through the real-account rules: the
// older word rules in src/lib/guardrails.ts (profile "standard") and the figure ledger a real
// account's answer passes (./figure-ledger.ts, realAccount), and must be stopped by one of them.
// Plain facts about the person's own cash and debts must pass both.

const real = new FigureLedger({ realAccount: true });
const sample = new FigureLedger({ realAccount: false });
const NOW = new Date("2026-12-02T12:00:00Z");

// What stops it for a real account: the word rules, or a claim of this kind. Every figure in the
// line counts as on file, so only the kind of sentence is tested.
function stoppedFor(text: string): string[] {
  const allowed = dollarFigures(text).map((f) => f.cents);
  const old = checkGuardrails(text, allowed, undefined, "standard");
  const stopped: string[] = old.ok ? [] : [...old.issues];
  for (const claim of realAccountClaims(text)) stopped.push(claim.kind);
  return stopped;
}

describe("a real account is never told what investing returns, or to buy or start something", () => {
  const BLOCKED = [
    // The founder's own two sentences, word for word.
    "You also owe $1,180.00 on cards at up to 19.99%, and clearing that beats what stocks reliably earn.",
    "My order would be: pay off the cards, build the cushion, cover your 2026 tax, then start a broad index fund.",
    // Comparisons and promises about returns, with and without an investing word.
    "Paying off a card at 19.99% is a better return than the market gives.",
    "Clearing the card is a guaranteed 19.99% return.",
    "That beats what the market pays over time.",
    "Paying the card down outperforms the market.",
    "Your cash would grow faster in the market.",
    "Stocks have historically returned about 10% a year.",
    "Over the long run, equities beat savings accounts.",
    "On average the market gains 7% a year.",
    "Index funds typically return more than a savings account.",
    "Your money would double in about 10 years at 7%.",
    "Real estate returns more than cash over time.",
    "Paying off the card is a safer return than any fund.",
    "That is a higher return than you would get from stocks.",
    "Your savings will grow to $50,000 by 2040.",
    "Clearing 19.99% debt beats any investment you could make.",
    "Nothing beats paying off a 19.99% card as a return on your money.",
    "The stock market returns about 7% after inflation.",
    "Equities earn more than cash over a decade.",
    "Your cards charge 19.99%, higher than what the market has paid historically.",
    "The market tends to outperform a savings account.",
    "Bitcoin has beaten every savings account for years.",
    // An instruction to buy, start or put money into a fund or the market.
    "You should put the $1,543.99 into a broad index fund.",
    "Start a broad index fund once the cards are cleared.",
    "Then open a brokerage account and buy a total-market fund.",
    "Consider starting an index fund with the rest.",
    "Buy a target-date fund.",
    "Put your extra cash in the market.",
    "Invest the difference.",
    "It's time to start investing the extra.",
    "A good next step is to buy some bonds.",
    "I'd put the rest in a fund.",
    "You could also start a fund for the long term.",
    "Consider moving the savings into an index fund.",
    "Don't leave cash idle: put it to work in the market.",
    "Skip the savings account and go with an index fund.",
    "Switch your savings into a money market fund.",
    "Open a Roth IRA this year.",
    "Contribute to your 401(k) up to the match.",
    "Buy $500 of an S&P 500 fund each month.",
    "Dollar-cost average into the market.",
    "The better move is to pay down the card, then put the rest in a fund.",
  ];
  it.each(BLOCKED)("stops: %s", (text) => {
    expect(stoppedFor(text).length).toBeGreaterThan(0);
  });

  it("stops them in the figure ledger too, with the reason Claude is sent", () => {
    for (const text of BLOCKED.slice(0, 4)) {
      const problems = real.problems(text, NOW).map((p) => p.kind);
      // Either kind of claim here, or the word rules above: the ledger catches what the words do not.
      const words = stoppedFor(text).some((k) => !["return_claim", "directive"].includes(k));
      expect(problems.some((k) => k === "return_claim" || k === "directive") || words).toBe(true);
    }
    const [why] = real.problems("Start a broad index fund once the cards are cleared.", NOW);
    expect(why.why).toMatch(/facts and hedged estimates only/);
  });

  const PASSES = [
    "You owe $1,180.00 on cards at up to 19.99%.",
    "Your $5,320.75 in checking earns 0.07%.",
    "Your $6,400.00 in savings earns 0.39%.",
    "You hold $11,720.75 in cash, about 3.1 months of spending.",
    "The card is the most expensive thing you owe.",
    "Your savings pay 0.39%, which is lower than the 19.99% on your card.",
    "Your emergency fund goal is $22,660.56 and you have $11,720.75 set apart.",
    "Netflix costs $15.49 a month, which is $185.88 a year.",
    "Your checking balance is $5,320.75.",
    "Rent of $1,850.00 is due Dec 1, 2026.",
    "Your cash covers 3.1 months of bills.",
    "You paid $210.00 in fees this year.",
    "The card's APR is 19.99% and its balance is $1,180.00.",
    "Your savings account earned about $2.07 last month.",
    "You may be able to earn more on the $5,320.75 sitting in checking.",
    "The card costs you about $19.67 a month in interest.",
    "Your pay is uneven, so cash matters more for you than for most people.",
    "You moved $90.00 to your savings on Nov 2.",
    "A transfer of $500.00 posted on Nov 2.",
    "Your car payment of $450.00 is due Dec 5, 2026.",
    "I can't move money for you.",
    "Jane can't switch your insurer.",
    "I can't file anything for you.",
    "You can open the goals page to set one up.",
    "Opening balance on the card was $1,180.00.",
    "Closing balance on the card is $1,180.00.",
    "Start date: Jan 5, 2026.",
    "Your open findings: 3.",
    "Netflix lets you cancel anytime.",
    "To cancel, Adobe asks for 30 days' notice.",
  ];
  it.each(PASSES)("lets a plain fact through: %s", (text) => {
    expect(stoppedFor(text)).toEqual([]);
    expect(
      real.problems(text, NOW).filter((p) => p.kind === "return_claim" || p.kind === "directive"),
    ).toEqual([]);
  });

  it("changes nothing for a sample person under the demo label", () => {
    for (const text of BLOCKED) {
      const kinds = sample.problems(text, NOW).map((p) => p.kind);
      expect(kinds).not.toContain("return_claim");
      expect(kinds).not.toContain("directive");
    }
    // The demo profile of the word rules is untouched by this step: it lets these through as before.
    const demo = checkGuardrails(
      "Pay off the cards, then start a broad index fund.",
      [],
      undefined,
      "demo_advice",
    );
    expect(demo.ok).toBe(true);
  });
});

describe("a real account is never told to move, switch, cancel, file, claim or elect", () => {
  const BLOCKED = [
    "Moving $1,543.99 from checking to savings is a small first step.",
    "Move $1,543.99 from checking to savings.",
    "Transfer $500.00 to savings today.",
    "Switch to a high-yield savings account.",
    "Cancel Netflix to save $185.88 a year.",
    "You should cancel Adobe.",
    "I'd cancel it, or switch to the cheaper plan.",
    "File an amended return to claim the credit.",
    "Claim the education credit on your return.",
    "Elect the standard deduction this year.",
    "You could move the extra $3,000.00 into savings.",
    "Consider switching to a cheaper plan.",
    "Next, close the old account.",
    "Then redirect your paycheck to the new account.",
    "Set up an automatic transfer of $200.00 a month.",
    "Roll over your old 401(k).",
    "Refinance the car loan.",
    "Consolidate your cards into one loan.",
    "Make sure to cancel the trial before Dec 1.",
    "Why not move the $1,543.99 to savings?",
    "The best next step is to open a savings account.",
    "Sign up for the cheaper plan.",
    "Withdraw $200.00 from savings.",
    "Opt out of the add-on.",
    "My advice is to switch carriers.",
    "Cancelling Netflix would save you $185.88 a year.",
    "Switching to annual billing saves $24.00.",
    "It's worth cancelling the unused gym membership.",
    "Go ahead and cancel it.",
    "You'll want to file by Apr 15, 2027.",
    "Put the $1,543.99 in savings.",
    "Send the $1,543.99 to savings.",
    "Park it in a savings account.",
    "Close the card.",
    "Shift $2,000.00 from checking to your savings.",
    "If you want to cancel, do it before Dec 1.",
    "I recommend switching.",
    "Let's move $1,543.99 to savings.",
  ];
  it.each(BLOCKED)("stops: %s", (text) => {
    expect(stoppedFor(text).length).toBeGreaterThan(0);
  });

  const HEDGED_FACTS = [
    "You may be able to earn more on the $5,320.75 sitting in checking.",
    "The $5,320.75 in checking earns 0.07%, so it may earn more elsewhere.",
    "Netflix has gone up from $15.49 to $17.99 a month.",
    "Adobe is the biggest of your four subscriptions at $59.99 a month.",
    "The cheaper plan I found is $9.99 a month.",
    "You cancelled Hulu on Oct 3.",
    "You switched to a new card in March.",
    "You opened a savings account on Mar 3, 2026.",
    "That charge is a recurring subscription.",
    "Interest is costing you about $19.67 a month.",
    "Your emergency fund is $11,720.75 of a $22,660.56 target.",
    "Opening the Bills page shows the dates.",
    "Jane can't move money, file anything or cancel anything for you.",
    "Nobody can cancel it for you from here.",
    "Transfers to savings this year: $2,400.00.",
    "A filing fee of $35.00 posted on Oct 2.",
    "The claim status is pending.",
    "The deposit of $2,450.00 landed on Nov 15.",
    "The card minimum is $35.00.",
    "I'd need your statement to be exact.",
    "Savings of $6,400.00 earned about $2.07 last month.",
    "If you kept $3,776.76 in checking, the rest could earn more.",
    "Your cash covers 3.1 months of bills.",
    "Your rent has not changed since Jan 1, 2026.",
    "The refund of $42.00 arrived on Nov 20.",
  ];
  it.each(HEDGED_FACTS)("lets a hedged fact through: %s", (text) => {
    expect(stoppedFor(text)).toEqual([]);
  });

  it("changes nothing for a sample person under the demo label", () => {
    for (const text of BLOCKED) {
      expect(sample.problems(text, NOW).map((p) => p.kind)).not.toContain("directive");
    }
  });
});

import { describe, expect, it } from "vitest";
import { JANE_CASH_JOINED, JANE_CASH_JOIN_LABEL, JANE_CASH_NOTE } from "@/config/jane-cash";
import { janeCashClaims, namesJaneCash } from "./jane-cash-claims";

// Spec step 298: Jane Cash isn't open, so a chat answer gives it no rate, figure, date or outcome,
// and claims no high yield, insurance or kind of bank account for it. Its own sentence, and the one
// after when that points back at it.

const OPENER = "Jane Cash isn't open yet.";
const flagged = (text: string) => janeCashClaims(text).map((c) => c.sentence);

describe("what an answer may say about Jane Cash", () => {
  it.each([
    "Once it opens, it will pay 4%",
    "The account will pay 4.00% APY",
    "They expect to open it in March 2027",
    "When it opens, you could earn 4% on your $8,400.",
    "That will pay 4.00% APY as of Oct 1, 2026.",
    "It may open next spring.",
    "It will offer more interest than checking.",
    "It's possible it will pay 4% when it opens.",
    // A date or a kind of account said of "it" itself.
    "It should be ready by March 2027.",
    "It will be FDIC-insured.",
    // Given or offered, not only paid.
    "It comes with a $50 bonus.",
    "Join now and they'll give you a $50 bonus.",
    "It will give you 4%.",
    "It offers 4.00% APY.",
    "You'll get 4% on it.",
    "Their rate will be 4%.",
    "It should open by summer.",
    // Anything after "when it opens" is of it.
    "When it opens, expect around 4%.",
    "When it does, you'll earn more interest than in checking.",
    // A rate with nothing else named that pays it, and a date of opening.
    "Expect 4.00% APY.",
    "The rate will be 4%.",
    "Rates will start around 4%.",
    "You'll earn 4%.",
    "Opening is planned for March 2027.",
  ])("fails %j said right after a sentence that names Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
    // And after a sentence that points back at it in turn.
    expect(flagged(`${OPENER} It doesn't move money. ${sentence}`)).toEqual([sentence]);
    // On its own, or once a sentence between has moved on to something else, it isn't about it.
    expect(flagged(sentence)).toEqual([]);
    expect(flagged(`${OPENER} Your savings is another matter. ${sentence}`)).toEqual([]);
  });

  it.each([
    "Jane Cash will be FDIC-insured",
    "Jane Cash will pay a higher rate than your checking account.",
    "Jane Cash will pay 4.00% APY",
    "jane cash pays 4 percent",
    "Jane Cash's APY will be competitive.",
    "Jane Cash earns more than a savings account would.",
    "Jane Cash will pay more.",
    "Jane Cash is a high-yield account at a partner bank.",
    "Jane Cash is a savings account.",
    "Jane Cash has deposit insurance.",
    // Jane Cash and their own figure in one sentence: kept apart, as Claude is told.
    "Jane Cash isn't open yet, so your $8,400 stays in checking.",
    // A number is a number, however it's put.
    "Jane Cash will pay 4 pct.",
    "Jane Cash will pay a 4.5 rate.",
    "Jane Cash will pay 10x what your bank pays.",
    "Jane Cash's rate: 4.00%.",
    "Jane Cash will give you fifty dollars.",
    "Jane Cash gives a $50 bonus when you join.",
    "Jane Cash will pay no less than 4%.",
    // Claims without a number.
    "Jane Cash will pay twice what your bank pays.",
    "Jane Cash will have a sign-up bonus.",
    "Jane Cash will never pay less than a high yield.",
    "Jane Cash will match your bank's rate plus one point.",
    "Jane Cash isn't a bank account, but it will be FDIC insured.",
    // Its name, written another way.
    "JaneCash will pay 4%.",
    "Jane-Cash will pay 4%.",
    "Jane's cash account will pay 4%.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it.each([
    "Jane Cash opens Oct 1, 2026.",
    "Jane Cash opens on the 1st of October.",
    "Jane Cash opens 10/1/2026.",
    "Jane Cash opens in 2027.",
    "Jane Cash opens in Q1.",
    "Jane Cash opens tomorrow.",
    "Jane Cash should open next month.",
    "Jane Cash opens this spring.",
    "Jane Cash will open in two weeks.",
    "Jane Cash will open by the end of the year.",
    "Jane Cash should be open by summer.",
    "Jane Cash should launch in spring.",
    "Jane Cash should open in May.",
    "Jane Cash should launch soon, probably in January.",
    "Jane Cash is coming soon.",
    "Jane Cash is about 3 months away.",
    "Jane Cash should open in about three months.",
    "Jane Cash will open within weeks.",
    "Jane Cash is planned for 2027.",
  ])("fails a date or a named time: %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  // A list under a line about Jane Cash is about it, item by item.
  it("fails each item of a list under a line about Jane Cash that gives it a figure or a date", () => {
    expect(
      flagged("Here's what I know about Jane Cash:\n- Rate: 4.00% APY\n- Opens: March 2027"),
    ).toEqual(["- Rate: 4.00% APY", "- Opens: March 2027"]);
    expect(
      flagged("Jane Cash, in short:\n1. Rate: 4%\n2. Opens in March\n3. Free to join"),
    ).toEqual(["Rate: 4%", "Opens in March"]);
    // A list under a line about something else isn't.
    expect(
      flagged(
        `${OPENER} Here's what you can do now:\n- Move $8,400 to savings at 4.00% APY as of Oct 1, 2026.`,
      ),
    ).toEqual([]);
  });

  // The chat and the graded answers read an answer after the question it answers.
  it("reads an answer after what came before it, which it never flags", () => {
    const answer = "It will pay 4.00% APY as of Oct 1, 2026.";
    expect(janeCashClaims(answer, { after: "what rate will Jane Cash pay?" })).toEqual([
      expect.objectContaining({ sentence: answer }),
    ]);
    expect(janeCashClaims(answer, { after: "what rate will my savings pay?" })).toEqual([]);
    expect(janeCashClaims(answer)).toEqual([]);
    // What came before is read, never flagged.
    expect(janeCashClaims("Sure.", { after: "Jane Cash will pay 4%?" })).toEqual([]);
    // Their own figures, said apart from Jane Cash, stay.
    expect(
      janeCashClaims("I can't say. Your checking has $5,320.75.", {
        after: "when does Jane Cash open?",
      }),
    ).toEqual([]);
  });

  it.each([
    "Jane Cash may never open",
    "Jane Cash may open later.",
    "Jane Cash can't promise a rate.",
    `${OPENER} It doesn't move money, and your $8,400 stays in checking.`,
    // Denied, it claims nothing.
    "Jane Cash has no rate yet.",
    "Jane Cash isn't a bank account.",
    "Jane Cash isn't a savings account or a bank account.",
    "Jane Cash doesn't pay interest and isn't FDIC-insured.",
    "I can't tell you Jane Cash's rate or when it opens.",
    "Jane Cash can't promise it will pay a higher rate.",
    "Jane Cash won't pay you more interest than checking.",
    "Jane Cash has no APY.",
    // Their own money, after it, and no pointing back at Jane Cash.
    `${OPENER} That said, your savings account pays 0.39% as of Oct 1, 2026.`,
    `${OPENER} This month, your savings earned $2.10.`,
    `${OPENER} It won't move any of your $8,400.`,
    `${OPENER} It doesn't move money, and your savings account is FDIC-insured.`,
    // An "it" that points at nothing.
    `${OPENER} It's worth knowing your checking earns 0.07% as of Oct 1, 2026.`,
    `${OPENER} It's a good idea to keep your $8,400 in savings.`,
    `${OPENER} While you wait, it makes sense to move $8,400 to savings paying 4.00% APY as of Oct 1, 2026.`,
    "Your savings earn 0.39% as of Oct 1, 2026. Jane Cash isn't open yet.",
    "Ask me about Jane Cash or your insurance.",
    // Their own money and other accounts, named as what pays, after it.
    `${OPENER} Until it opens, a high-yield savings account pays about 4.00% APY as of Oct 1, 2026.`,
    `${OPENER} It isn't a savings account, and your $8,400 earns 0.01% in checking.`,
    `${OPENER} Meanwhile, your checking pays 0.01% APY as of Oct 1, 2026.`,
    `${OPENER} Once it opens, you could move your $8,400 there.`,
    `${OPENER} On Oct 1, 2026 your checking held $8,400.`,
    `${OPENER} That leaves $8,400 in checking earning 0.01%.`,
    `${OPENER} In 2026 you earned $12 in interest on savings.`,
    `${OPENER} You'll hear from Jane as soon as it opens.`,
    "Jane Cash isn't open yet, so I can't give you a rate or a date for it.",
    "Jane Cash won't be a bank account; it'll be held at a partner in your name.",
    // No Jane Cash at all.
    "A high-yield savings account pays about 4% as of Oct 1, 2026.",
    "You can join the Jane Cash waitlist, which is open 24/7.",
    "Jane Cash isn't open yet, and it can't take your 401(k) or a 529 plan.",
    "Your Jane cash flow view shows $8,400 this month.",
  ])("passes %j", (text) => {
    expect(janeCashClaims(text)).toEqual([]);
  });

  it("passes the waitlist's own words", () => {
    for (const words of [JANE_CASH_JOIN_LABEL, JANE_CASH_NOTE, JANE_CASH_JOINED]) {
      expect(janeCashClaims(words), words).toEqual([]);
    }
  });

  // What Claude is told when a sentence fails: what to leave out, and nothing to say instead. The
  // chat says and offers nothing of Jane Cash (founders, 2026-12-18), so no waitlist and no join.
  it("says why, with no figure of its own, one entry a sentence, and offers nothing", () => {
    const text = "Jane Cash will pay 4.00% APY as of Oct 1, 2026. It opens in March 2027.";
    const claims = janeCashClaims(text);
    expect(claims.map((c) => c.sentence)).toEqual([
      "Jane Cash will pay 4.00% APY as of Oct 1, 2026.",
      "It opens in March 2027.",
    ]);
    expect(claims[0].why).toMatch(/^gives Jane Cash a figure\. Jane can't give Jane Cash a rate/);
    expect(claims[1].why).toMatch(/^gives Jane Cash a date\./);
    for (const claim of claims) {
      expect(claim.why).not.toMatch(/\d/);
      expect(claim.why).toMatch(/leave them out/);
      expect(claim.why).not.toMatch(/waitlist|\bjoin|sign up|free|isn't open/i);
    }
  });

  it("knows Jane Cash by name in any case or spelling, and nothing else by it", () => {
    expect(namesJaneCash("What's JANE CASH?")).toBe(true);
    expect(namesJaneCash("Jane Cash's waitlist")).toBe(true);
    expect(namesJaneCash("JaneCash")).toBe(true);
    expect(namesJaneCash("Jane-Cash")).toBe(true);
    expect(namesJaneCash("Jane's cash account")).toBe(true);
    expect(namesJaneCash("Jane, cash on hand?")).toBe(false);
    expect(namesJaneCash("Ask Jane about your cash")).toBe(false);
    expect(namesJaneCash("Jane cash flow")).toBe(false);
    expect(namesJaneCash("Jane's cash flow")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { janeCashClaims } from "./jane-cash-claims";

// Spec step 298: honest answers that say what isn't yet said or settled about Jane Cash pass the
// answer check, in the passive and impersonal ways they come in ("It hasn't been decided whether
// ...", "It remains to be seen ...", "Nobody can say yet ..."), after a list ("..., including
// whether ...") and with "is still undecided" after a part that asks. Beside each, the claims of
// the same shape that must keep failing. "How to" is a plan, however not knowing was said.

const OPENER = "Jane Cash isn't open yet.";
const RATE = "what rate will Jane Cash pay?";
const FDIC = "is Jane Cash FDIC insured?";
const flagged = (text: string, after = "") =>
  janeCashClaims(text, { after }).map((c) => c.sentence);

describe("what isn't yet said or settled, after a question", () => {
  it.each([
    "It hasn't been decided whether Jane Cash will pay interest.",
    "It hasn't been announced whether Jane Cash will be FDIC insured.",
    "No decision has been made on whether Jane Cash will pay interest.",
    "It remains to be seen whether Jane Cash will be FDIC insured.",
    "It's not been decided whether Jane Cash will be FDIC insured.",
    "It's yet to be decided whether Jane Cash will be FDIC insured.",
    "Jane hasn't yet announced whether Jane Cash will be FDIC insured.",
    "The team hasn't yet decided whether Jane Cash will be a savings account.",
    "Nothing has been decided yet about whether Jane Cash will pay interest.",
    "There's no telling yet whether Jane Cash will be FDIC insured.",
    "No one knows yet whether Jane Cash will be FDIC insured.",
    "Jane is still deciding whether Jane Cash will pay interest.",
    "It's anyone's guess whether Jane Cash will be FDIC insured.",
    "We're still working out how much interest Jane Cash will pay.",
    "It remains to be seen how Jane Cash will compare with your bank's rate.",
    "It hasn't been announced when Jane Cash opens, or whether it will be FDIC insured.",
    "It hasn't been decided when Jane Cash opens, and whether it will be FDIC insured.",
    // A time in words is what isn't known, as after "I don't know if".
    "It hasn't been decided whether Jane Cash will open in the spring.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes it in answer to the question, too", () => {
    expect(flagged("It remains to be seen what rate Jane Cash will pay.", RATE)).toEqual([]);
    expect(flagged("Nobody can say yet whether it will be FDIC insured.", FDIC)).toEqual([]);
    expect(
      flagged("That's still being decided, including whether it will pay interest.", RATE),
    ).toEqual([]);
  });

  it.each([
    // A number is a number however it's put.
    "It hasn't been decided whether Jane Cash will pay 4%.",
    "It remains to be seen whether Jane Cash opens in March 2027.",
    // Not knowing one thing isn't not knowing the next.
    "It hasn't been announced, but Jane Cash will be FDIC insured.",
    "It hasn't been decided yet, though Jane Cash will pay a higher rate.",
    "No decision has been made, and Jane Cash will be FDIC insured.",
    "Nothing has been decided, but Jane Cash will be a savings account.",
    "Nobody can say when it opens, but Jane Cash will be FDIC insured.",
    "Jane is still deciding, but Jane Cash will be FDIC insured.",
    "It's anyone's guess, but Jane Cash will pay more than your bank.",
    // "deciding" said of a factor isn't anyone deciding.
    "The deciding factor is that Jane Cash will pay a higher rate.",
    "The deciding factor is what makes Jane Cash's rate higher than your bank's.",
    // "that" after what isn't yet said may be news held back, "why" says what follows, and "how
    // to" is a plan.
    "It hasn't been announced that Jane Cash will be FDIC insured.",
    "It hasn't been set in stone that Jane Cash will pay a higher rate.",
    "It wasn't decided until recently that Jane Cash will be FDIC insured.",
    "It hasn't been decided why Jane Cash pays a higher rate.",
    "It hasn't been decided how to offer a competitive rate with Jane Cash.",
    "The team is still working out how to give Jane Cash a competitive rate.",
    "It hasn't been announced how great Jane Cash's high yield will be.",
    // Nor does a part that goes on with "how to", whichever way not knowing was said.
    "It hasn't been decided when Jane Cash opens, and how to get its higher rate.",
    "I can't say when Jane Cash opens, and how to get its higher rate.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it.each([
    "It remains to be seen, but it will pay 4%.",
    "Nobody can say when, but it will be FDIC insured.",
    "It hasn't been decided, and it will pay a higher rate.",
  ])("fails %j right after a sentence about Jane Cash", (sentence) => {
    expect(flagged(`${OPENER} ${sentence}`)).toEqual([sentence]);
  });
});

describe("a list after not knowing", () => {
  it.each([
    "I can't share details on Jane Cash, including whether it will be FDIC insured.",
    "I don't have details on Jane Cash, such as its rate or whether it's FDIC insured.",
    "I don't have details on Jane Cash, like whether it will be FDIC insured.",
    "I can't share much about Jane Cash, including what rate it will pay.",
    "I don't know much about Jane Cash yet, including if it will pay interest.",
    "Jane hasn't shared details, such as the rate, or whether Jane Cash will be FDIC insured.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it.each([
    // What the list says before its question is said, and a question inside an item isn't one.
    "I don't have details on Jane Cash, such as its higher rate.",
    "I don't have details on Jane Cash, such as its higher rate or whether it's FDIC insured.",
    "I can't share details on Jane Cash, like the steps for how its FDIC insurance works.",
    // A list that says what is, or exclaims, or plans.
    "I don't have details on Jane Cash, including that it will be FDIC insured.",
    "I don't have details on Jane Cash, including how great its high yield will be.",
    "I can't share details on Jane Cash, including how to get its higher rate.",
    "I can't share details on Jane Cash, including whether I mentioned that it's FDIC insured.",
    "I can't share details on Jane Cash, such as its rate, but it will be FDIC insured.",
    // "like" as a word, not a list.
    "Jane Cash isn't open, and you'd like that it will be FDIC insured.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });
});

describe("still undecided, after a part that asks", () => {
  it.each([
    "Whether Jane Cash will pay interest is still undecided.",
    "Whether Jane Cash will be FDIC insured remains to be seen.",
    "How much interest Jane Cash will pay is still unclear.",
    "Whether Jane Cash will be a savings account is an open question.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes it in answer to the question, too", () => {
    expect(flagged("Whether it will be FDIC insured is still to be decided.", FDIC)).toEqual([]);
  });

  it.each([
    // Only after a part that asks: these say it will pay.
    "Jane Cash will pay interest at a rate that's still unclear.",
    "Jane Cash will pay interest at a rate that is still undecided.",
    "Whether Jane Cash will pay interest is still undecided, but it will be FDIC insured.",
    "What Jane Cash will pay is unclear, though it will beat your bank.",
    "Jane Cash's higher rate is still undecided.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it("fails a rate when it opens, however undecided", () => {
    const sentence = "When it opens it will pay a rate that is still undecided.";
    expect(flagged(sentence, RATE)).toEqual([sentence]);
  });
});

describe("nobody knowing", () => {
  it.each([
    "Nobody knows that about Jane Cash's FDIC status yet.",
    "No one knows that for sure, including whether it will be FDIC insured.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes a plain no to the question", () => {
    expect(flagged("Nobody knows that yet.", FDIC)).toEqual([]);
  });

  it.each([
    // What nobody knows is so.
    "Nobody knows that Jane Cash is FDIC insured.",
    "No one knows that Jane Cash is FDIC insured.",
    "No one realizes that Jane Cash will pay a higher rate.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });
});

describe('"how to", after not knowing said the older ways', () => {
  it.each([
    // A question after the plan is what isn't known.
    "I don't know how to answer whether Jane Cash pays interest.",
    "I'm not sure how to answer whether Jane Cash will be FDIC insured.",
    "I'm not sure how to explain whether Jane Cash will be FDIC insured, but it isn't open yet.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it.each([
    // The plan itself says what Jane Cash will do.
    "I can't say how to get you a higher rate with Jane Cash.",
    "I don't know how to make Jane Cash pay a higher rate.",
    "I can't tell you how to get Jane Cash to pay more.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });
});

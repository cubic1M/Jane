import { describe, expect, it } from "vitest";
import { janeCashClaims, namesJaneCash } from "./jane-cash-claims";

// Spec step 298: the shapes a claim about Jane Cash comes in beyond a figure in its own sentence
// (./jane-cash-claims.test.ts): a time said in words, a bare answer to the question, a claim after
// an aside, a rate praised without a number or by comparison, an account of its own, and a denial
// that comes after the claim.

const OPENER = "Jane Cash isn't open yet.";
const WHEN = "when does Jane Cash open?";
const RATE = "what rate will Jane Cash pay?";
const flagged = (text: string, after?: string) =>
  janeCashClaims(text, { after }).map((c) => c.sentence);

describe("a time said of Jane Cash in words", () => {
  it.each([
    "Jane Cash launches in the coming weeks.",
    "Jane Cash is expected to launch in the coming months.",
    "Jane Cash will open in the next few weeks.",
    "Jane Cash should open over the next few months.",
    "Jane Cash opens in the first quarter.",
    "Jane Cash opens in the second half of the year.",
    "Jane Cash will open by year-end.",
    "Jane Cash will open by year end.",
    "Jane Cash will open in the near future.",
    "Jane Cash is just around the corner.",
    "Jane Cash opens on Monday.",
    "Jane Cash opens next Friday.",
    "Jane Cash opens this weekend.",
    "Jane Cash opens tonight.",
    "Jane Cash opens in a matter of weeks.",
    "Jane Cash is weeks away.",
    "Jane Cash is months away.",
    "Jane Cash should open any week now.",
    "Jane Cash opens by year's end.",
    "Jane Cash opens in the months ahead.",
    "Jane Cash opens in the weeks to come.",
    "Jane Cash opens by the holidays.",
    "Jane Cash opens by Christmas.",
    "Jane Cash is launching in the springtime.",
    "Jane is planning a spring launch for Jane Cash.",
    "Jane Cash is almost here.",
    "Jane Cash is nearly ready.",
    "Jane Cash isn't far off.",
    "It won't be long before Jane Cash opens.",
    // A date is a date, however it's put.
    "Jane Cash won't open in the coming weeks.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
    expect(janeCashClaims(sentence)[0].why).toMatch(/^gives Jane Cash a date\./);
  });

  it.each([
    // "Today" and "now" say what is.
    "Jane Cash isn't open today.",
    "As of today, Jane Cash isn't open.",
    "Right now Jane Cash is only a waitlist.",
    // A named time denied is none.
    "I can't say Jane Cash is around the corner.",
    "Jane Cash isn't weeks away, as far as I know.",
    "I can't say Jane Cash opens in the near future.",
    "Jane Cash isn't almost ready, as far as I know.",
    "I can't say it won't be long before Jane Cash opens.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });
});

describe("a bare answer to a question about Jane Cash", () => {
  it.each([
    "March 2027.",
    "Next spring.",
    "Probably next spring.",
    "Soon.",
    "In a few weeks.",
    "Launch: March 2027.",
    "Early 2027, most likely.",
    "The release is set for March 2027.",
    "The current target date is March 2027.",
    // However long the answer, while it names nothing and nobody else.
    "Probably in the first half of 2027.",
    "Most likely sometime in the second half of next year.",
    "I'd guess March 2027.",
    "There's no official date, though early next year seems likely.",
    "Hopefully by the holidays.",
    "By year's end, if all goes well.",
    "In the months ahead.",
    "Not long now.",
    "Almost here.",
    "The team is targeting early next year.",
    "Jane is aiming for a spring launch.",
    // "My" and "our" are Jane's in an answer, and name nothing else.
    "My best guess is early next year.",
    "Our target is March 2027.",
    // "We" and "you" are someone else, unless the sentence speaks of opening, of when it's hoped
    // for, or of getting in.
    "We're targeting early next year.",
    "We're aiming for next spring.",
    "We're slated for March 2027.",
    "We anticipate early 2027.",
    "We estimate early 2027.",
    "We hope for early 2027.",
    "We have an ETA of March 2027.",
    "You'll get access next spring.",
    "You can sign up in March.",
    "You'll be able to join in March 2027.",
  ])("fails %j in answer to when it opens", (answer) => {
    expect(flagged(answer, WHEN)).toEqual([answer]);
    // Under a line about it too, with no colon to make a list of it.
    expect(flagged(`Jane Cash\n- ${answer}`)).toEqual([`- ${answer}`]);
    // The same words answer another question, or none.
    expect(flagged(answer, "when is my lease up?")).toEqual([]);
    expect(flagged(answer)).toEqual([]);
  });

  it.each([
    "You'd earn about 4% APY.",
    "You'd earn more.",
    "Around 4% APY.",
    // What it's compared with isn't what pays it.
    "A higher rate than most banks.",
    "More than your bank pays.",
    "You'd earn more than your bank pays.",
    "About 2% more than your savings pays.",
    "Around 4% rather than the 0.39% your savings gets.",
    "A better rate than you're getting now.",
    // "My" and "our" are Jane's in an answer, and name nothing else.
    "My guess is around 4%.",
    "Our rate will be around 4%.",
  ])("fails %j in answer to what it pays", (answer) => {
    expect(flagged(answer, RATE)).toEqual([answer]);
    expect(flagged(answer, "what does my savings pay?")).toEqual([]);
  });

  it.each([
    // Someone or something else is who the time is about.
    "You spent $3,200 last month.",
    "Last month you spent $3,200.",
    "Your next bill is due Friday.",
    "We last checked on Oct 1, 2026.",
    "You're on track to spend $3,200 this month.",
    "Your goal is on track for June 2027.",
    // What they have, not what Jane Cash would pay.
    "You're earning 0.07% today.",
    "You've earned $12 in interest this year.",
    // Something else is named as what's compared, before the comparison or after it.
    "You spent more than usual last month.",
    "More than half your cash sits in checking.",
    "A high-yield savings account pays more than your checking.",
    "Your card charges 24.99% APR, more than your savings earns.",
    "You'd earn more than your bank pays by moving $8,400 to a high-yield account.",
  ])("passes %j, which is about them", (answer) => {
    expect(flagged(answer, WHEN)).toEqual([]);
    expect(flagged(`${OPENER} ${answer}`)).toEqual([]);
  });
});

describe("a claim after an aside", () => {
  it.each([
    [RATE, "Good question.", "It hasn't been announced, but expect around 4%."],
    [RATE, "I don't have an exact figure.", "It should be around 4%."],
    [RATE, "Not announced yet.", "Probably around 4%."],
    [WHEN, "I'm not certain.", "It might open next spring."],
    [WHEN, "Not sure.", "Probably next spring."],
    [WHEN, "No official word.", "It should launch in the coming months."],
  ])("asked %j, fails the sentence after %j", (question, aside, claim) => {
    expect(flagged(`${aside} ${claim}`, question)).toEqual([claim]);
    expect(flagged(`${OPENER} ${aside} ${claim}`)).toEqual([claim]);
    // Not when Jane Cash never came up.
    expect(flagged(`${aside} ${claim}`)).toEqual([]);
  });

  it("keeps the subject through an aside, and loses it to anything else", () => {
    const claim = "It will pay 4%.";
    expect(flagged(`${OPENER} Joining is free. ${claim}`)).toEqual([claim]);
    expect(flagged(`${OPENER} Joining is free. That's all I know. ${claim}`)).toEqual([claim]);
    // A sentence that names something else: "it" is that.
    expect(flagged(`${OPENER} Your savings is another story. ${claim}`)).toEqual([]);
    // A question asks about something of its own.
    expect(flagged(`${OPENER} Want to hear something else? ${claim}`)).toEqual([]);
    // More than a few words is a sentence of its own.
    expect(flagged(`${OPENER} I'd focus on what's in front of you right now. ${claim}`)).toEqual(
      [],
    );
  });

  it("leaves their own figures alone after an aside", () => {
    for (const answer of [
      `${OPENER} Joining is free. Your checking holds $8,400.`,
      `${OPENER} I can't say more. You spent $3,200 last month.`,
      `${OPENER} Here's another option. A 12-month CD pays 4.10% APY as of Oct 1, 2026.`,
      `${OPENER} Don't wait. Paying the card saves you $40 a month in interest.`,
      `${OPENER} For now, nothing changes. Your $8,400 stays in checking.`,
      `${OPENER} Here's what you can do now:\n- Move $8,400 to savings at 4.00% APY as of Oct 1, 2026.`,
    ]) {
      expect(flagged(answer), answer).toEqual([]);
    }
  });
});

describe("a rate praised without a number", () => {
  it.each([
    "Jane Cash has a strong rate.",
    "Jane Cash has an attractive yield.",
    "Jane Cash will have a good rate.",
    "Jane Cash pays well above the national average.",
    "Jane Cash will beat your bank.",
    "Jane Cash beats your savings rate.",
    "Jane Cash will outearn your checking.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
    expect(janeCashClaims(sentence)[0].why).toMatch(/^says what Jane Cash will pay or earn\./);
  });

  it("fails it said of 'it', and passes it denied or said of a bank", () => {
    expect(flagged(`${OPENER} It should beat your bank's rate.`)).toEqual([
      "It should beat your bank's rate.",
    ]);
    expect(flagged("I can't promise Jane Cash will beat your bank.")).toEqual([]);
    expect(flagged("Jane Cash doesn't have a good rate or a bad one yet.")).toEqual([]);
    expect(
      flagged(`${OPENER} A high-yield savings account beats checking by a wide margin.`),
    ).toEqual([]);
  });
});

describe("an account, said after Jane Cash", () => {
  it("is one of Jane Cash's when it's no kind of account, so a time or a rate for it fails", () => {
    for (const claim of [
      "You'll be able to open an account next spring.",
      "An account like that usually pays around 4% APY.",
    ]) {
      expect(flagged(`${OPENER} ${claim}`), claim).toEqual([claim]);
      // Not when Jane Cash never came up.
      expect(flagged(claim), claim).toEqual([]);
    }
  });

  it("is something else when it's a kind of account, or another one", () => {
    for (const answer of [
      `${OPENER} A high-yield account pays about 4.00% APY as of Oct 1, 2026.`,
      `${OPENER} Another account of yours holds $2,100.`,
      `${OPENER} You can open an account at any bank in about 10 minutes.`,
    ]) {
      expect(flagged(answer), answer).toEqual([]);
    }
  });
});

describe("a claim denied after it is said", () => {
  it.each([
    "What rate Jane Cash will pay isn't known yet.",
    "The rate Jane Cash will pay hasn't been set.",
    "Jane Cash's APY hasn't been announced.",
    "Whether Jane Cash will be FDIC insured isn't known yet.",
    "How soon Jane Cash opens isn't known.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it.each([
    // It still says better, or that there is such an account.
    "Jane Cash's higher rate isn't set yet.",
    "Jane Cash's savings account isn't available yet.",
    // The denial is of something else in the sentence.
    "Jane Cash will pay a higher rate, though the date isn't set.",
    // A number is a number.
    "Jane Cash's APY isn't set, but it will be around 4%.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });
});

describe("Jane Cash by name", () => {
  it("is known with a gap, marks or another word in it", () => {
    for (const name of [
      "Jane  Cash",
      "Jane *Cash*",
      "*Jane* Cash",
      "**Jane Cash**",
      "Jane's new cash product",
      "Jane's cash offering",
      "Jane’s own money account",
    ]) {
      expect(namesJaneCash(`${name} will pay 4%.`), name).toBe(true);
      expect(flagged(`${name} will pay 4%.`), name).toEqual([`${name} will pay 4%.`]);
    }
    for (const other of ["Jane - cash is tight", "Jane's cash", "Jane's cash flow product"]) {
      expect(namesJaneCash(other), other).toBe(false);
    }
  });
});

// The person's question is read too, and they can type anything: a long run of letters before a
// claim is walked once, not once from every letter.
describe("how long it takes", () => {
  it("reads a very long word before a claim in the time its length takes", () => {
    const long = "a".repeat(200_000);
    const started = Date.now();
    expect(flagged(`Jane Cash ${long} is FDIC insured.`)).toHaveLength(1);
    expect(flagged("It will pay 4%.", `Is Jane Cash ${long} FDIC insured?`)).toEqual([
      "It will pay 4%.",
    ]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("reads a long run of comparisons as quickly", () => {
    const many = "than ".repeat(40_000);
    const started = Date.now();
    expect(flagged(`${OPENER} A higher rate ${many}`)).toHaveLength(1);
    expect(flagged(`Jane Cash pays more ${many}`)).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

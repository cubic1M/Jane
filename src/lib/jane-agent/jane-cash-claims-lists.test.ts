import { describe, expect, it } from "vitest";
import { janeCashClaims } from "./jane-cash-claims";

// Spec step 298: an honest answer that lists what isn't known about Jane Cash passes the answer
// check however the list is joined. A list goes on asking into a part after it that asks ("...,
// including its rate and whether it will be FDIC insured."), a list of three or more goes on past
// its commas ("..., including its rate, timing, or whether ..."), and a claim word inside an item's
// own question ("or whether it will be ...") makes nothing said before it a claim. What a list says
// before its question, or in a part of its own, is still said.

const RATE = "what rate will Jane Cash pay?";
const FDIC = "is Jane Cash FDIC insured?";
const flagged = (text: string, after = "") =>
  janeCashClaims(text, { after }).map((c) => c.sentence);

describe("a list of what isn't known, joined by 'or' or 'and'", () => {
  it.each([
    // The recheck's five (RC2-2).
    "I don't have details on Jane Cash, such as its rate or whether it will be FDIC insured.",
    "I can't share details about Jane Cash yet, including its rate or whether it will be FDIC insured.",
    "I can't share details about Jane Cash yet, including its rate and whether it will be FDIC insured.",
    "I can't share details about Jane Cash yet, including its timing and whether it will be FDIC insured.",
    "I can't share details about Jane Cash yet, including when it opens and whether it will be FDIC insured.",
    // And more of the same shapes.
    "I can't share much about Jane Cash, like its fees and whether it'll pay interest.",
    "I can't share details on Jane Cash, including its rate, and whether it will be FDIC insured.",
    "I can't share details on Jane Cash, including its timing and if it will be a savings account.",
    "I don't know much about Jane Cash yet, such as its terms and how much interest it will pay.",
    "I don't know the details of Jane Cash, including the rate, the timing and whether it will be FDIC insured.",
    "Nothing has been announced about Jane Cash, including its rate or whether it will pay interest.",
    "I don't have details on Jane Cash, such as its rate or whether it's FDIC insured.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes it in answer to the question, without the name", () => {
    expect(
      flagged(
        "I can't say much yet, including its rate and whether it will be FDIC insured.",
        FDIC,
      ),
    ).toEqual([]);
    expect(
      flagged(
        "I'm not sure about the details, such as the rate or whether it will be insured.",
        RATE,
      ),
    ).toEqual([]);
    expect(
      flagged(
        "I don't have details on Jane Cash yet, like when it opens or whether it will be FDIC insured.",
        FDIC,
      ),
    ).toEqual([]);
  });

  it.each([
    // What the list says before its question is said.
    "I can't share details on Jane Cash, including its higher rate and whether it will be FDIC insured.",
    "I can't share details on Jane Cash, including its high yield and whether it will be FDIC insured.",
    "I don't have details on Jane Cash, such as its high rate or whether it will be FDIC insured.",
    "I don't have details on Jane Cash, such as its strong rate or whether it will be FDIC insured.",
    "I can't share details on Jane Cash, including that it's FDIC insured and whether it pays interest.",
    "I can't share details on Jane Cash, including the bonus and whether it's FDIC insured.",
    "I can't share details on Jane Cash, including when it opens in March and whether it's FDIC insured.",
    "I can't share details on Jane Cash, including its 4% APY and whether it's FDIC insured.",
    // A part after the list that says, not asks, is said.
    "I can't share details on Jane Cash, including its rate and it will be FDIC insured.",
    "I can't share details on Jane Cash, including its rate, and it will be FDIC insured.",
    "I can't share details on Jane Cash, including its rate, but it will be FDIC insured.",
    "I can't share details on Jane Cash, including its rate and which will be FDIC insured.",
    "I can't share details on Jane Cash, including its rate and when it opens it will pay more interest.",
    "I can't share details on Jane Cash, including its rate and how great its high yield will be.",
    "I can't say much about Jane Cash, including its rate and whether it beats your bank, but it will be FDIC insured.",
    // And a list after a claim is no list of what isn't known.
    "Jane Cash will be FDIC insured, including its rate and whether it pays interest.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });
});

// The claim word "will" in an item's question is that item's: "rate" before it is only named.
describe("a claim word in an item's own question", () => {
  it("makes no rate said before it a claim, whether or not the question says 'will'", () => {
    for (const ask of ["whether it's FDIC insured", "whether it will be FDIC insured"]) {
      const sentence = `I don't have details on Jane Cash, such as its rate or ${ask}.`;
      expect(flagged(sentence), sentence).toEqual([]);
    }
  });

  it("still makes a rate a claim where the word is outside what isn't known", () => {
    for (const sentence of [
      "I can't say whether Jane Cash will be FDIC insured, but its rate will be higher.",
      "Jane Cash will have a rate, but I can't say whether it will be FDIC insured.",
      "I can't share details on Jane Cash, such as its rate that it will pay or whether it is FDIC insured.",
    ]) {
      expect(flagged(sentence), sentence).toEqual([sentence]);
    }
  });
});

// A list of three or more, or one after not knowing with no "including": each part after a comma
// or "and" goes on listing, from the question that opens one of its items. What it says before
// that is said, and so is a part after a list that says rather than lists.
describe("a list of three or more", () => {
  it.each([
    "I can't share details about Jane Cash yet, including its rate, timing, or whether it will be FDIC insured.",
    "I can't share details about Jane Cash yet, including its rate, its timing and whether it will be FDIC insured.",
    "I can't share details about Jane Cash yet, including its rate and timing, or whether it will be FDIC insured.",
    "I can't share specifics on Jane Cash, like the rate, fees, or whether it will be FDIC insured.",
    "I don't have details on Jane Cash, such as its rate, its fees or whether it'll be FDIC insured.",
    "I can't say much about Jane Cash, including its timing, its fees, its rules and whether it will be FDIC insured.",
    "I don't know Jane Cash's rate, timing or whether it will be FDIC insured.",
    "I can't say when Jane Cash opens, what it will pay, its fees, or whether it will be FDIC insured.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes it in answer to the question, without the name", () => {
    expect(
      flagged("I don't know its rate, its fees, nor whether it will be FDIC insured.", FDIC),
    ).toEqual([]);
    expect(
      flagged(
        "Nothing has been announced about Jane Cash's rate, fees, or whether it will pay interest.",
        RATE,
      ),
    ).toEqual([]);
  });

  it.each([
    // What an item says before its question is said.
    "I can't share details on Jane Cash, including its rate, its high yield, or whether it's FDIC insured.",
    "I don't know Jane Cash's rate, it will be FDIC insured, or whether it pays interest.",
    "I can't say whether Jane Cash opens soon, it's FDIC insured, or whether it pays interest.",
    "I don't know Jane Cash's rate, and it's FDIC insured or whether it pays more.",
    "I don't know Jane Cash's rate, its 4% bonus or whether it's FDIC insured.",
    // A part that says, not lists, after the list.
    "I can't share details on Jane Cash, including its rate, timing, and it will be FDIC insured.",
    "I don't know Jane Cash's rate, timing, but it will be FDIC insured.",
    "I don't know Jane Cash's rate, timing, except that it will be FDIC insured.",
    "I can't say much about Jane Cash, including its timing, I know it's FDIC insured, or whether it pays interest.",
    // No list goes on after a semicolon, nor after a claim.
    "I don't know Jane Cash's rate; it's FDIC insured, or whether it pays interest.",
    "Jane Cash will be FDIC insured, its rate, or whether it pays interest.",
    "Jane Cash pays a higher rate, its fees, or whether it's insured.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });
});

import { describe, expect, it } from "vitest";
import { janeCashClaims } from "./jane-cash-claims";

// Spec step 298: what isn't yet said or settled, said after the claim it covers ("Jane Cash's FDIC
// status hasn't been shared yet."), passes in the same words it passes before a question ("It
// hasn't been shared whether ..."): shared, disclosed, released, finalized, settled, made public,
// worked out, being decided, still to be decided, remains to be seen. Never where the sentence
// says better, and never past the end of its own part of the sentence.

const RATE = "what rate will Jane Cash pay?";
const FDIC = "is Jane Cash FDIC insured?";
const flagged = (text: string, after = "") =>
  janeCashClaims(text, { after }).map((c) => c.sentence);

describe("what isn't yet said or settled, after the claim", () => {
  it.each([
    // The recheck's own (RC2-3).
    "Jane Cash's FDIC status hasn't been shared yet.",
    "Jane Cash's FDIC status hasn't been disclosed.",
    "Jane Cash's FDIC status hasn't been released.",
    "Jane Cash's FDIC status hasn't been finalized.",
    "Jane Cash's FDIC status hasn't been made public.",
    "Jane Cash's FDIC status hasn't been worked out yet.",
    "Jane Cash's FDIC status hasn't been settled.",
    "Jane Cash's FDIC status is still being decided.",
    "Jane Cash's FDIC status is still to be decided.",
    "Jane Cash's FDIC status remains to be seen.",
    "Whether Jane Cash will be FDIC insured hasn't been shared yet.",
    "Whether Jane Cash will be FDIC insured is still being worked out.",
    // And the same words put the other ways they come.
    "Jane Cash's FDIC status hasn't been announced yet.",
    "Whether Jane Cash will be FDIC insured hasn't been announced yet.",
    "Whether Jane Cash will be FDIC insured remains to be seen.",
    "Jane Cash's FDIC status hasn't yet been announced.",
    "Jane Cash's FDIC status is yet to be seen.",
    "Jane Cash's FDIC coverage has yet to be shared.",
    "Jane Cash's FDIC coverage is being finalized.",
    "Jane Cash's FDIC status isn't finalized yet.",
    "Jane Cash's FDIC status isn't disclosed yet.",
    "Jane Cash's savings account status hasn't been shared.",
    "Jane Cash isn't open yet. Its FDIC status remains to be seen.",
  ])("passes %j", (sentence) => {
    expect(flagged(sentence)).toEqual([]);
  });

  it("passes it in answer to the question, without the name", () => {
    expect(flagged("Its FDIC status hasn't been disclosed.", FDIC)).toEqual([]);
    expect(flagged("Whether it'll be FDIC insured is still being decided.", FDIC)).toEqual([]);
    expect(flagged("Jane Cash's rate hasn't been shared yet.", RATE)).toEqual([]);
    expect(flagged("What Jane Cash will pay hasn't been made public.", RATE)).toEqual([]);
  });

  it.each([
    // It says better.
    "Jane Cash's higher rate hasn't been shared yet.",
    "Jane Cash's high yield is still being finalized.",
    // What isn't settled is in a part of its own, or in the next sentence.
    "Jane Cash will be FDIC insured, which hasn't been shared.",
    "Jane Cash will be FDIC insured; when hasn't been decided.",
    "Jane Cash will be FDIC insured, but that hasn't been made public.",
    "Jane Cash will be FDIC insured, though the limit is still being decided.",
    "Jane Cash is FDIC insured and how much remains to be seen.",
    "Jane Cash pays interest, and its rate is still being decided.",
    // "Isn't shared" says something else as often: only after "been" or "yet to be".
    "Jane Cash pays interest that isn't shared with banks.",
    // A number is a number however it's put.
    "Jane Cash will pay 4% and the date remains to be seen.",
    "Jane Cash will open on March 3; the rate hasn't been shared.",
  ])("fails %j", (sentence) => {
    expect(flagged(sentence)).toEqual([sentence]);
  });

  it("fails a claim in one sentence that the next says isn't settled", () => {
    expect(flagged("Jane Cash will be FDIC insured. The limit is still being decided.")).toEqual([
      "Jane Cash will be FDIC insured.",
    ]);
    expect(
      flagged("It opens in March, but the rate remains to be seen.", "when does Jane Cash open?"),
    ).toEqual(["It opens in March, but the rate remains to be seen."]);
  });
});

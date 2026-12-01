import { describe, expect, it } from "vitest";
import { CHECK_SAVING_MAX_SHARE_OF_OUTFLOW } from "@/config/detection";
import { PEOPLE } from "@/config/people";
import { buildProfile } from "@/profile/build";
import { inputFor } from "@/profile/sample";
import { checkCodeOf, checkSuggestion, checkSuggestions, yearlyOutflowCents } from "./check";
import { runDetectors } from "./index";
import type { Suggestion } from "./contract";

// Gate 2 for the suggestion cards: what every detector offers the sample people passes its own
// re-check, and a card that promises more than the data supports does not.

const cardsOf = (id: string, advice: boolean) => {
  const data = inputFor(id);
  return { data, cards: runDetectors({ profile: buildProfile(data), data, advice }) };
};

describe("the suggestion checker keeps what the detectors offer the sample people", () => {
  for (const p of PEOPLE) {
    for (const advice of [false, true]) {
      it(`${p.id}, advice ${advice}`, () => {
        const { data, cards } = cardsOf(p.id, advice);
        const { dropped } = checkSuggestions(data, cards);
        expect(dropped.map((d) => [d.suggestion.id, d.reason])).toEqual([]);
      });
    }
  }
});

describe("the suggestion checker drops what the data does not support", () => {
  const { data, cards } = cardsOf("renter", true);
  const saver = cards.find((c) => c.worthKind === "saves" && !c.factOnly)!;

  it("has a saving to tamper with", () => {
    expect(saver).toBeTruthy();
    expect(yearlyOutflowCents(data)).toBeGreaterThan(0);
  });

  it("a saving larger than a year of what the person pays out", () => {
    const ceiling = yearlyOutflowCents(data)! * CHECK_SAVING_MAX_SHARE_OF_OUTFLOW;
    expect(checkSuggestion({ ...saver, worthCents: ceiling + 1 }, data).ok).toBe(false);
    expect(checkSuggestion({ ...saver, worthCents: ceiling }, data).ok).toBe(true);
  });

  it("a negative or fractional worth", () => {
    expect(checkSuggestion({ ...saver, worthCents: -1 }, data).ok).toBe(false);
    expect(checkSuggestion({ ...saver, worthCents: 10.5 }, data).ok).toBe(false);
  });

  it("a student loan interest deduction worth more than the deduction at the top rate", () => {
    const card = { ...saver, capability: "taxes", topic: "student_loan_interest" } as Suggestion;
    expect(checkSuggestion({ ...card, worthCents: 92_501 }, data).ok).toBe(false);
    expect(checkSuggestion({ ...card, worthCents: 25_000 }, data).ok).toBe(true);
  });

  it("says nothing about outflow for a person with no charges", () => {
    expect(yearlyOutflowCents({ ...data, transactions: [] })).toBeNull();
  });

  it("names a dropped card for the ops event by its capability and topic only", () => {
    expect(checkCodeOf({ capability: "taxes", topic: "student_loan_interest" })).toBe(
      "TAXES_STUDENT_LOAN_INTEREST",
    );
  });
});

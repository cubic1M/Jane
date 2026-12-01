import { describe, expect, it } from "vitest";
import { flatten } from "./diff";
import { cardsNamePageRows } from "./invariants";

// The findings gates, page agreement (src/sweep/invariants.ts cardsNamePageRows): a card that says a
// charge recurs names a row of the Subscriptions and regular bills page.

describe("a stream card and the Subscriptions page", () => {
  it("agree when the card's row is on the page", () => {
    expect(
      cardsNamePageRows({
        "gates.pageRows.0": "merchant:netflix",
        "gates.pageRows.1": "merchant:verizon wireless",
        "gates.cardRows.0": "subscription_review|merchant:netflix",
        "gates.cardRows.1": "bill_negotiation|merchant:verizon wireless",
      }),
    ).toEqual([]);
  });

  it("disagree when a card names a merchant the page does not list", () => {
    expect(
      cardsNamePageRows({
        "gates.pageRows.0": "merchant:netflix",
        "gates.cardRows.0": "price_increase|merchant:masterclass",
      }),
    ).toEqual([
      "gates.cardRows.0: a price_increase card names merchant:masterclass, which the page does not list",
    ]);
  });

  it("has nothing to say about a person with no such cards", () => {
    expect(cardsNamePageRows({ "gates.pageRows.0": "merchant:netflix" })).toEqual([]);
  });

  // flatten adds a ".length" leaf to every array, empty ones too: it is not a card or a row.
  it("reads the arrays the snapshot flattens, lengths and all", () => {
    const flat = flatten({
      gates: {
        pageRows: ["merchant:netflix"],
        cardRows: ["subscription_review|merchant:netflix"],
      },
    });
    expect(cardsNamePageRows(flat)).toEqual([]);
    expect(cardsNamePageRows(flatten({ gates: { pageRows: [], cardRows: [] } }))).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { figureOf } from "./ledger-entry";

describe("figureOf", () => {
  it("says an estimate's figure a year, and a counted one as it is", () => {
    expect(figureOf({ cents: 41_600, yearly: true, state: "estimated" })).toBe("about $416.00/yr");
    expect(figureOf({ cents: 9_588, yearly: true, state: "verified" })).toBe("$95.88/yr");
  });

  it("a request sent to the bank has no figure until a credit counts", () => {
    expect(figureOf({ cents: 0, yearly: false, state: "done", sent: true })).toBe("Request sent");
    expect(figureOf({ cents: 0, yearly: false, state: "not_seen", sent: true })).toBe(
      "Nothing credited",
    );
    expect(figureOf({ cents: 3_400, yearly: false, state: "verified", sent: false })).toBe(
      "$34.00",
    );
  });

  // Night QA 10-30: a low balance marked done read "about $0.00/yr".
  it("says there's no dollar estimate rather than about $0.00", () => {
    expect(figureOf({ cents: 0, yearly: true, state: "done" })).toBe("No dollar estimate");
    expect(figureOf({ cents: 0, yearly: true, state: "estimated" })).toBe("No dollar estimate");
  });
});

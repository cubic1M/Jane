import { describe, expect, it } from "vitest";
import { milesByYear, milesIn, milesWritten } from "@/lib/business-miles";

describe("business miles for each tax year", () => {
  it("reads the object for any year, and the old pair for the year it holds", () => {
    const profile = {
      businessMiles: 10,
      businessMilesYear: 2027,
      businessMilesByYear: { "2026": 1_200, "2027": 4 },
    };
    expect(milesIn(profile, 2026)).toBe(1_200);
    // An old instance changed the old pair after the backfill: for its year the pair is read.
    expect(milesIn(profile, 2027)).toBe(10);
    expect(milesIn(profile, 2025)).toBe(0);
    expect(milesIn(null, 2026)).toBe(0);
  });

  it("an old row (no object) reads as the year it was entered for", () => {
    const old = { businessMiles: 1_200, businessMilesYear: 2026, businessMilesByYear: {} };
    expect(milesIn(old, 2026)).toBe(1_200);
    expect(milesIn(old, 2027)).toBe(0);
    expect(milesIn({ businessMiles: 1_200, businessMilesYear: 2026 }, 2026)).toBe(1_200);
  });

  it("ignores junk in the object", () => {
    const junk = { "2026": 5, abc: 3, "2027": -1, "2028": 1.5, "20299": 2 };
    expect(
      milesByYear({ businessMiles: null, businessMilesYear: null, businessMilesByYear: junk }),
    ).toEqual({ "2026": 5 });
    expect(
      milesByYear({ businessMiles: null, businessMilesYear: null, businessMilesByYear: [1] }),
    ).toEqual({});
  });

  it("a write sets one year, keeps the others, carries an old row's pair in, and mirrors the old pair", () => {
    const old = { businessMiles: 1_200, businessMilesYear: 2026, businessMilesByYear: {} };
    expect(milesWritten(old, 2027, 10)).toEqual({
      businessMiles: 10,
      businessMilesYear: 2027,
      businessMilesByYear: { "2026": 1_200, "2027": 10 },
    });
    expect(milesWritten(null, 2026, 7)).toEqual({
      businessMiles: 7,
      businessMilesYear: 2026,
      businessMilesByYear: { "2026": 7 },
    });
  });
});

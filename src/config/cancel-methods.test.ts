import { describe, expect, it } from "vitest";
import { CANCEL_METHODS } from "./cancel-methods";

describe("the cancel methods table", () => {
  it("has a source for every row, on the web", () => {
    expect(CANCEL_METHODS).toHaveLength(56);
    for (const row of CANCEL_METHODS) {
      expect(row.sources.length, row.merchant).toBeGreaterThan(0);
      for (const source of row.sources) expect(source, row.merchant).toMatch(/^https:\/\//);
      expect(row.steps.length, row.merchant).toBeGreaterThan(0);
      expect(row.aliases.length, row.merchant).toBeGreaterThan(0);
    }
  });

  it("keeps an email only where the merchant's own page takes a cancellation by email", () => {
    const withEmail = CANCEL_METHODS.filter((row) => row.email).map((row) => row.merchant);
    expect(withEmail.sort()).toEqual(["Blue Apron", "Equinox", "Headspace"]);
    // And email is the first channel only where the research made it so.
    const emailFirst = CANCEL_METHODS.filter((row) => row.channel === "email");
    expect(emailFirst.map((row) => row.merchant).sort()).toEqual(["Blue Apron", "Equinox"]);
  });

  it("gives no two merchants the same alias", () => {
    const aliases = CANCEL_METHODS.flatMap((row) => row.aliases);
    expect(new Set(aliases).size).toBe(aliases.length);
  });
});

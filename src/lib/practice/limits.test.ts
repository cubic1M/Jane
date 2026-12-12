import { describe, expect, it } from "vitest";
import { checkLimits, parseDollars } from "./limits";

const check = (targetCents: unknown, acceptCents: unknown, currentCents = 10000) =>
  checkLimits({ targetCents, acceptCents, currentCents });

describe("limits", () => {
  it("accepts a target at or below the accept line, which is below today's price", () => {
    expect(check(7000, 8500)).toEqual({
      ok: true,
      limits: { targetCents: 7000, acceptCents: 8500 },
    });
    expect(check(8000, 8000).ok).toBe(true);
  });

  it("refuses what is not whole cents", () => {
    for (const bad of [70.5, "7000", NaN, Infinity, null, undefined, 1e21]) {
      expect(check(bad, 8500).ok).toBe(false);
      expect(check(7000, bad).ok).toBe(false);
    }
  });

  it("refuses zero and negative prices", () => {
    expect(check(0, 8500).ok).toBe(false);
    expect(check(-100, 8500).ok).toBe(false);
    expect(check(7000, 0).ok).toBe(false);
  });

  it("refuses a target above the accept line", () => {
    const r = check(9000, 8500);
    expect(r).toEqual({ ok: false, why: "The target price can't be higher than the accept line." });
  });

  it("refuses an accept line that is not below today's price", () => {
    expect(check(7000, 10000).ok).toBe(false);
    expect(check(7000, 12000).ok).toBe(false);
    const r = check(7000, 10000);
    expect(!r.ok && r.why).toContain("$100.00");
  });

  it("refuses absurd prices", () => {
    expect(check(1, 8500).ok).toBe(false);
    expect(check(999, 8500).ok).toBe(false);
    expect(check(1000, 8500).ok).toBe(true);
    expect(check(5_000_000, 6_000_000, 7_000_000).ok).toBe(false);
  });
});

describe("typed prices", () => {
  it("reads dollars and cents", () => {
    expect(parseDollars("85")).toBe(8500);
    expect(parseDollars("85.5")).toBe(8550);
    expect(parseDollars("$85.05")).toBe(8505);
    expect(parseDollars(" $ 1,085.00 ")).toBe(108500);
    expect(parseDollars("0.99")).toBe(99);
  });
  it("refuses everything else", () => {
    for (const bad of [
      "",
      "abc",
      "-5",
      "85.123",
      "1,08",
      "8 5",
      "1e3",
      "$",
      ".5",
      null,
      85,
      undefined,
    ]) {
      expect(parseDollars(bad), String(bad)).toBeNull();
    }
  });
});

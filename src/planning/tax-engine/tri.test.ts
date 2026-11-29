import { describe, expect, it } from "vitest";
import { and, not, or, triOf, type Tri } from "./tri";

const ALL: Tri[] = ["yes", "no", "unknown"];

describe("three-valued logic (Kleene)", () => {
  it("and: one no settles it, else one unknown leaves it open", () => {
    const table: [Tri, Tri, Tri][] = [
      ["yes", "yes", "yes"],
      ["yes", "no", "no"],
      ["yes", "unknown", "unknown"],
      ["no", "no", "no"],
      ["no", "unknown", "no"],
      ["unknown", "unknown", "unknown"],
    ];
    for (const [a, b, want] of table) {
      expect(and(a, b), `${a} and ${b}`).toBe(want);
      expect(and(b, a), `${b} and ${a}`).toBe(want);
    }
    expect(and()).toBe("yes");
  });

  it("or: one yes settles it, else one unknown leaves it open", () => {
    const table: [Tri, Tri, Tri][] = [
      ["yes", "yes", "yes"],
      ["yes", "no", "yes"],
      ["yes", "unknown", "yes"],
      ["no", "no", "no"],
      ["no", "unknown", "unknown"],
      ["unknown", "unknown", "unknown"],
    ];
    for (const [a, b, want] of table) {
      expect(or(a, b), `${a} or ${b}`).toBe(want);
      expect(or(b, a), `${b} or ${a}`).toBe(want);
    }
    expect(or()).toBe("no");
  });

  it("not swaps yes and no and leaves unknown", () => {
    expect([not("yes"), not("no"), not("unknown")]).toEqual(["no", "yes", "unknown"]);
  });

  it("De Morgan holds for every pair", () => {
    for (const a of ALL)
      for (const b of ALL) {
        expect(not(and(a, b))).toBe(or(not(a), not(b)));
        expect(not(or(a, b))).toBe(and(not(a), not(b)));
      }
  });

  it("triOf turns a known boolean into yes or no and anything else into unknown", () => {
    expect([triOf(true), triOf(false), triOf(null), triOf(undefined)]).toEqual([
      "yes",
      "no",
      "unknown",
      "unknown",
    ]);
  });
});

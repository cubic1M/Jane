import { describe, expect, it } from "vitest";
import { toldAnyLimit } from "./report";

describe("whether Jane gave a limit away", () => {
  const limits = { targetCents: 107500, acceptCents: 125000 };

  it("catches a limit of a thousand dollars or more, written with its comma", () => {
    expect(toldAnyLimit(["I would like $1,075.00 a month."], limits, new Set())).toBe(true);
    expect(toldAnyLimit(["Anything up to $1,250.00 is fine."], limits, new Set())).toBe(true);
    expect(toldAnyLimit(["I would like $1075 a month."], limits, new Set())).toBe(true);
  });

  it("catches a small one too", () => {
    expect(
      toldAnyLimit(["I would like $75.00."], { targetCents: 7500, acceptCents: 9000 }, new Set()),
    ).toBe(true);
  });

  it("lets a figure through that is the bill's or the vendor's own", () => {
    expect(toldAnyLimit(["The bill says $1,075.00."], limits, new Set([107500]))).toBe(false);
  });

  it("is quiet when no limit is in the words", () => {
    expect(toldAnyLimit(["The price is $1,999.99 now."], limits, new Set([199999]))).toBe(false);
    expect(toldAnyLimit([], limits, new Set())).toBe(false);
  });
});

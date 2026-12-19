import { describe, expect, it } from "vitest";
import { dollars, parseAmountCents } from "./money";

describe("parseAmountCents", () => {
  it.each([
    ["12.50", 1250],
    ["$12.50", 1250],
    ["1,234.56", 123_456],
    ["$123,456.78", 12_345_678],
    ["0.99", 99],
    ["$.99", 99],
    [".05", 5],
    ["25", 2500],
    ["0.00", 0],
    // Credits, as providers print them.
    ["-25.00", -2500],
    ["-$25.00", -2500],
    ["(25.00)", -2500],
    ["($25.00)", -2500],
    ["25.00 CR", -2500],
    ["$25.00 cr", -2500],
    ["25.00-", -2500],
    ["  12.50  ", 1250],
  ])("reads %j as %j cents", (raw, cents) => {
    expect(parseAmountCents(raw)).toBe(cents);
  });

  it.each([
    "",
    "--",
    "-",
    "$",
    "abc",
    "12.5",
    "12.505",
    "1,23.45",
    "12.50.10",
    "1e5",
    "$12.50 per month",
    "12,50",
    "9999999999.00",
    "1,000,000.00",
    "NaN",
  ])("refuses %j", (raw) => {
    expect(parseAmountCents(raw)).toBeNull();
  });

  it("takes exactly 1 cent apart as 1 cent apart", () => {
    expect((parseAmountCents("100.01") ?? 0) - (parseAmountCents("100.00") ?? 0)).toBe(1);
  });
});

describe("dollars", () => {
  it.each([
    [0, "$0.00"],
    [5, "$0.05"],
    [123_456, "$1,234.56"],
    [-2500, "-$25.00"],
  ])("writes %i as %s", (cents, text) => expect(dollars(cents)).toBe(text));
});

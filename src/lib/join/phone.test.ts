import { describe, expect, it } from "vitest";
import { normalizeUsPhone, showUsPhone } from "./phone";

describe("a US phone number as typed", () => {
  it.each([
    "(650) 555-0123",
    "650-555-0123",
    "650.555.0123",
    "6505550123",
    "1 650 555 0123",
    "+1 (650) 555-0123",
    "  +16505550123  ",
  ])("stores %j as E.164", (typed) => {
    expect(normalizeUsPhone(typed)).toBe("+16505550123");
  });

  it.each([
    ["", "nothing"],
    ["555-0123", "no area code"],
    ["650-555-012", "a digit short"],
    ["650-555-01234", "a digit over"],
    ["150-555-0123", "an area code starting 1"],
    ["050-555-0123", "an area code starting 0"],
    ["911-555-0123", "a service code as the area"],
    ["650-155-0123", "an exchange starting 1"],
    ["+44 20 7946 0958", "another country"],
    ["+650 555 0123", "a plus without the 1"],
    ["2 650 555 0123", "another country code"],
    ["650-555-0123 ext 4", "words"],
    ["650-555-CALL", "letters"],
    ["6".repeat(40), "far too long"],
  ])("refuses %j (%s)", (typed) => {
    expect(normalizeUsPhone(typed)).toBeNull();
  });
});

describe("a stored number, as it's written", () => {
  it("reads as typed in the US, and back to the same number", () => {
    expect(showUsPhone("+16505550123")).toBe("(650) 555-0123");
    expect(normalizeUsPhone(showUsPhone("+16505550123"))).toBe("+16505550123");
  });
});

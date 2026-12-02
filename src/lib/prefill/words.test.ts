import { describe, expect, it } from "vitest";
import { accountLine, chipOf, countLine } from "@/lib/prefill/words";

describe("the count line", () => {
  it("says how many Jane filled, with where they came from", () => {
    expect(countLine({ filled: 4, total: 5, told: 2, bank: 2 })).toBe(
      "Jane filled 4 of 5: 2 you told it, 2 from your bank.",
    );
    expect(countLine({ filled: 2, total: 5, told: 0, bank: 2 })).toBe(
      "Jane filled 2 of 5: 2 from your bank.",
    );
    expect(countLine({ filled: 0, total: 3, told: 0, bank: 0 })).toBe("Jane filled 0 of 3.");
  });

  it("says nothing when there is nothing to count", () => {
    expect(countLine({ filled: 0, total: 0, told: 0, bank: 0 })).toBeNull();
  });
});

describe("the account line", () => {
  it("says how many more use the person's account, and that they are not counted", () => {
    expect(accountLine([])).toBeNull();
    expect(accountLine(["holder"])).toBe("1 more uses your account: check it.");
    expect(accountLine(["holder", "account_email"])).toBe("2 more use your account: check them.");
  });
});

describe("the chip", () => {
  it("names the source in words, with the day for the person's own answer", () => {
    expect(chipOf("told", "2026-10-03", "2026-12-01")).toBe("Your answer, Oct 3");
    expect(chipOf("told", "2025-10-03", "2026-12-01")).toBe("Your answer, Oct 3, 2025");
    expect(chipOf("bank", null, "2026-12-01")).toBe("Your bank");
    expect(chipOf("account", null, "2026-12-01")).toBe("From your account: check it");
    expect(chipOf("guess", null, "2026-12-01")).toBe("A guess: check it");
    expect(chipOf("reference", null, "2026-12-01")).toBe("From Jane's list");
    expect(chipOf(null, null, "2026-12-01")).toBeNull();
  });
});

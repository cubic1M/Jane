import { describe, expect, it } from "vitest";
import { accountPhrase, annualFeeOnly } from "@/lib/prefill/load/bank";

describe("accountPhrase", () => {
  it("says the kind and the last four, and never an account's name", () => {
    expect(accountPhrase("checking", "4821")).toBe("checking account ending in 4821");
    expect(accountPhrase("savings", "0007")).toBe("savings account ending in 0007");
    expect(accountPhrase("credit card", "1234")).toBe("credit card ending in 1234");
  });

  it("says what it has when it has only one part", () => {
    expect(accountPhrase("checking", null)).toBe("checking account");
    expect(accountPhrase("other", "4821")).toBe("account ending in 4821");
    expect(accountPhrase(null, null)).toBeNull();
  });

  it("takes a mask only when it is two to four digits", () => {
    expect(accountPhrase("checking", "4821 9988 77")).toBe("checking account");
    expect(accountPhrase("checking", "abcd")).toBe("checking account");
  });
});

describe("annualFeeOnly", () => {
  const rows = (...descriptions: string[]) => ({
    transactions: descriptions.map((description) => ({ description })),
  });
  it("is true only when every row is a card's annual fee", () => {
    expect(annualFeeOnly(rows("ANNUAL MEMBERSHIP FEE"))).toBe(true);
    expect(annualFeeOnly(rows("ANNUAL MEMBERSHIP FEE", "OVERDRAFT FEE"))).toBe(false);
    expect(annualFeeOnly(rows())).toBe(false);
    expect(annualFeeOnly(null)).toBe(false);
  });
});

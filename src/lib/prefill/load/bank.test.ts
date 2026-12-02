import { describe, expect, it } from "vitest";
import { prepareExplainInput } from "@/lib/explain-input";
import { accountPhrase, annualFeeOnly, openFeeLines } from "@/lib/prefill/load/bank";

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

describe("the pairing of the explain input's rows with the evidence's", () => {
  const fee = (
    id: string,
    date: string,
    amountCents: number,
    description: string,
    category: string,
  ) => ({
    id,
    date,
    amountCents,
    description,
    category,
  });
  const transactions = [
    fee("a", "2026-10-09", 3400, "OVERDRAFT FEE", "BANK_FEES_OVERDRAFT_FEES"),
    fee("c", "2026-10-25", -1000, "FEE REFUND", "BANK_FEES_OTHER_BANK_FEES"),
    fee("b", "2026-10-21", 3400, "LATE FEE", "BANK_FEES_LATE_FEES"),
  ];
  const prepared = (rows: unknown[]) =>
    prepareExplainInput(
      { type: "bank_fees", evidence: { transactions: rows }, annualSavingsCents: null },
      { allCharges: true },
    ).input.charges;

  it("has one row for each of the evidence's rows, in the same order (the loader relies on it)", () => {
    const rows = prepared([...transactions, null, "x"]);
    expect(rows).toHaveLength(5);
    expect(rows.slice(0, 3).map((r) => r.date)).toEqual(transactions.map((t) => t.date));
  });

  it("lists the open amounts, oldest first, with each fee's own kind word", () => {
    expect(openFeeLines({ transactions }, prepared(transactions))).toEqual([
      { date: "2026-10-09", cents: 2400, label: "overdraft fee", txId: "a" },
      { date: "2026-10-21", cents: 3400, label: "late fee", txId: "b" },
    ]);
  });

  it("gives nothing, so the old kit stays, when a row cannot be read or the lists do not pair", () => {
    const withNull = [...transactions, null];
    expect(openFeeLines({ transactions: withNull }, prepared(withNull))).toBeNull();
    expect(openFeeLines({ transactions }, prepared(transactions).slice(1))).toBeNull();
    const text = [{ ...transactions[0], amountCents: "34" }];
    expect(openFeeLines({ transactions: text }, prepared(text))).toBeNull();
  });
});

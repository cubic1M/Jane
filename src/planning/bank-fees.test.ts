import { describe, expect, it } from "vitest";
import { bankFeesYear, givesFeeBack, type FeeTx } from "./bank-fees";
import { refundSubject } from "./fee-credits";

const fee = (date: string, amountCents: number, pfc = "BANK_FEES_OVERDRAFT_FEES"): FeeTx => ({
  date,
  amountCents,
  description: amountCents > 0 ? "OVERDRAFT FEE" : "OVERDRAFT FEE REVERSAL",
  pfc,
});

describe("bankFeesYear", () => {
  it("counts fees over a year, scaled up from fewer months", () => {
    expect(bankFeesYear([fee("2026-08-20", 3400), fee("2026-09-24", 3400)], 3)).toEqual({
      seenCents: 6800,
      yearCents: 27_200,
      count: 2,
      monthsOfData: 3,
      estimated: true,
      lines: [fee("2026-09-24", 3400), fee("2026-08-20", 3400)],
    });
  });

  // Debugger 10-30: one $35 overdraft in 3 months said "Could save about $140.00 a year". One
  // fee isn't a pace: it counts once, as the report's finding does.
  it("counts a single fee once, not scaled up", () => {
    expect(bankFeesYear([fee("2026-09-24", 3400)], 3)).toEqual({
      seenCents: 3400,
      yearCents: 3400,
      count: 1,
      monthsOfData: 3,
      estimated: true,
      lines: [fee("2026-09-24", 3400)],
    });
  });

  // Debugger 11-01: three $3 service fees on checking and one $41 late fee on a card. The report
  // said $36 + $41 a year (it paces each account); /saved said "about $200.00/yr", the late fee
  // paced along with the others.
  it("paces each account's fees on their own, as the report's findings do", () => {
    const service = (date: string): FeeTx => ({
      date,
      amountCents: 300,
      description: "MONTHLY SERVICE FEE",
      pfc: "BANK_FEES_OTHER_BANK_FEES",
      accountId: "checking",
    });
    const late: FeeTx = {
      date: "2026-09-28",
      amountCents: 4100,
      description: "LATE FEE - PAYMENT DUE 09/25",
      pfc: "BANK_FEES_LATE_FEES",
      accountId: "card",
    };
    const fees = [service("2026-08-25"), service("2026-09-25"), service("2026-10-25"), late];
    expect(bankFeesYear(fees, 3)).toMatchObject({ seenCents: 5000, yearCents: 3600 + 4100 });
  });

  // Night QA 10-30: a $95 annual fee in 3 months of statements counted as $380 a year.
  it("counts a card's annual fee once a year, not scaled up with the rest", () => {
    const annual: FeeTx = {
      date: "2026-09-03",
      amountCents: 9500,
      description: "ANNUAL MEMBERSHIP FEE",
      pfc: "BANK_FEES_OTHER_BANK_FEES",
    };
    const fees = [fee("2026-08-20", 3400), fee("2026-09-24", 3400), annual];
    expect(bankFeesYear(fees, 3)?.yearCents).toBe(6800 * 4 + 9500);
  });

  it("leaves out a fee the bank gave back (messy-bank QA)", () => {
    const foreign = fee("2026-08-02", 128, "BANK_FEES_FOREIGN_TRANSACTION_FEES");
    expect(bankFeesYear([fee("2026-09-24", 3400), fee("2026-09-26", -3400), foreign], 3)).toEqual({
      seenCents: 128,
      // The one fee left counts once.
      yearCents: 128,
      count: 1,
      monthsOfData: 3,
      estimated: true,
      lines: [foreign],
    });
    expect(bankFeesYear([fee("2026-09-24", 3400), fee("2026-09-26", -3400)], 3)).toBeNull();
  });

  it("gives back one fee per reversal, and only within FEE_REVERSAL_DAYS", () => {
    const twoFeesOneBack = [
      fee("2026-09-24", 3400),
      fee("2026-09-25", 3400),
      fee("2026-09-26", -3400),
    ];
    expect(bankFeesYear(twoFeesOneBack, 12)).toMatchObject({ seenCents: 3400, count: 1 });
    // A refund months later is not a reversal of that fee, and it came before the next one: both fees
    // were paid (walker 12-01: a February credit cancelled an unpaid November fee).
    const late = [fee("2026-01-10", 3400), fee("2026-05-01", -3400), fee("2026-07-01", 3400)];
    expect(bankFeesYear(late, 12)).toMatchObject({ seenCents: 6800, count: 2 });
  });

  it("takes a partial refund off the total", () => {
    expect(bankFeesYear([fee("2026-09-24", 3400), fee("2026-09-26", -1700)], 12)).toMatchObject({
      seenCents: 1700,
      count: 1,
    });
  });

  // CodeRabbit on #2480: credits are set against every fee, a processor's refund is not the bank's, and a
  // part credit of an annual fee comes off what is still owed of it.
  it("reads a fee given back by its category or its words, money in only, and not a processor's", () => {
    const back = (description: string, amountCents = -3_400, pfc: string | null = null) =>
      givesFeeBack({ description, amountCents, pfc });
    expect(back("LATE FEE REVERSAL")).toBe(true);
    expect(back("REVERSAL OF LATE FEE")).toBe(true);
    expect(back("LATE FEE WAIVED")).toBe(true);
    expect(back("ANYTHING", -3_400, "BANK_FEES_LATE_FEES")).toBe(true);
    expect(back("LATE FEE REVERSAL", 3_400)).toBe(false);
    expect(back("GROCERY REFUND")).toBe(false);
    expect(back("STRIPE PROCESSING FEE REFUND")).toBe(false);
    // Other bank-fee kinds by their words, a bare reversal with a date after it, and not a merchant's.
    expect(back("FOREIGN TRANSACTION FEE REFUND", -300, "BANK_FEES_OTHER_BANK_FEES")).toBe(true);
    expect(back("CASH ADVANCE FEE REFUND", -300, "BANK_FEES_OTHER_BANK_FEES")).toBe(true);
    expect(back("ANNUAL CARD FEE REFUND", -9_500, "BANK_FEES_OTHER_BANK_FEES")).toBe(true);
    expect(back("FEE REVERSAL 06/20", -3_400, "BANK_FEES_OTHER_BANK_FEES")).toBe(true);
    // A school's or gym's refund may be money in under a fee category, but it names what it refunds, so it
    // cancels only a fee that names the same (src/planning/fee-matching3.test.ts).
    expect(refundSubject("GYM ANNUAL MEMBERSHIP FEE REFUND")).toEqual(["gym"]);
    expect(refundSubject("FEE REFUND FOR TUITION")).toEqual(["tuition"]);
    expect(refundSubject("TUITION FEE REFUND")).toEqual(["tuition"]);
    expect(back("ACH CREDIT SMITH CO CONSULTING FEE", -40_000)).toBe(false);
  });

  it("gives an ATM fee's refund to the ATM fee, not to a late fee of the same size", () => {
    const f = (date: string, cents: number, pfc: string, description = "FEE") =>
      ({ ...fee(date, cents, pfc), accountId: "card", description }) as FeeTx;
    const lines = [
      f("2026-09-01", 3_500, "BANK_FEES_ATM_FEES"),
      f("2026-09-02", 3_900, "BANK_FEES_LATE_FEES"),
      f("2026-09-03", 3_900, "BANK_FEES_LATE_FEES"),
      f("2026-09-10", -3_500, "BANK_FEES_OTHER_BANK_FEES", "ATM FEE REFUND"),
    ];
    expect(bankFeesYear(lines, 12)).toMatchObject({ seenCents: 7_800, count: 2 });
  });

  it("takes a part refund of an annual fee off the annual fee, not off the pace", () => {
    const annual = {
      ...fee("2026-09-03", 10_000, "BANK_FEES_OTHER_BANK_FEES"),
      description: "ANNUAL MEMBERSHIP FEE",
    };
    const lines = [
      annual,
      { ...fee("2026-09-04", -5_000, "BANK_FEES_OTHER_BANK_FEES"), description: "FEE REVERSAL" },
      fee("2026-09-10", 1_200),
      fee("2026-09-20", 1_200),
    ];
    // $50.00 of the annual fee once, and $24.00 of other fees over two months paced to a year.
    expect(bankFeesYear(lines, 2)?.yearCents).toBe(5_000 + 2_400 * 6);
  });
});

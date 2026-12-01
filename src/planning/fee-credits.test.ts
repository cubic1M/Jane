import { afterEach, describe, expect, it, vi } from "vitest";
import { FEE_REVERSAL_DAYS } from "@/config/detection";
import { addDays } from "@/lib/dates";
import { givesLateFeeBack, netFeeCredits } from "./fee-credits";

// Walker 12-01: a credit counts against a fee only on the same account, on or after the fee's day, and
// within FEE_REVERSAL_DAYS. The days are the person's own YYYY-MM-DD, so the clock never decides.

const fee = (date: string, cents = 3_900, accountId = "card") => ({
  date,
  amountCents: cents,
  accountId,
  pfc: "BANK_FEES_LATE_FEES",
});
const credit = (date: string, cents = -3_900, accountId = "card", pfc: string | null = null) => ({
  date,
  amountCents: cents,
  accountId,
  pfc,
});
const left = (fees: ReturnType<typeof fee>[], credits: ReturnType<typeof credit>[]) =>
  netFeeCredits(fees, credits).map((r) => r.leftCents);

describe("which credit gives which fee back", () => {
  afterEach(() => vi.useRealTimers());

  it("takes a credit on the fee's own day and up to the window after it, and no later", () => {
    const day = "2026-11-10";
    expect(left([fee(day)], [credit(day)])).toEqual([0]);
    expect(left([fee(day)], [credit(addDays(day, FEE_REVERSAL_DAYS))])).toEqual([0]);
    expect(left([fee(day)], [credit(addDays(day, FEE_REVERSAL_DAYS + 1))])).toEqual([3_900]);
  });

  it("never takes a credit from before the fee, however near", () => {
    expect(left([fee("2026-11-10")], [credit("2026-11-09")])).toEqual([3_900]);
    expect(left([fee("2026-11-10")], [credit("2026-02-10")])).toEqual([3_900]);
  });

  it("never takes a credit from another account", () => {
    expect(left([fee("2026-11-10")], [credit("2026-11-12", -3_900, "checking")])).toEqual([3_900]);
  });

  it("gives an exact credit first, then a part credit to the oldest fee still owing", () => {
    const fees = [fee("2026-10-01"), fee("2026-10-02"), fee("2026-10-03")];
    const credits = [credit("2026-10-05", -2_000), credit("2026-10-04", -3_900)];
    // The $39.00 credit gives the first fee back whole; the $20.00 one comes off the next.
    expect(left(fees, credits)).toEqual([0, 1_900, 3_900]);
  });

  it("keeps a credit for one kind of fee off another kind", () => {
    const overdraft = credit("2026-11-12", -3_900, "card", "BANK_FEES_OVERDRAFT_FEES");
    expect(left([fee("2026-11-10")], [overdraft])).toEqual([3_900]);
    expect(
      left(
        [fee("2026-11-10")],
        [credit("2026-11-12", -3_900, "card", "BANK_FEES_OTHER_BANK_FEES")],
      ),
    ).toEqual([0]);
  });

  it("reads a fee refund by its words or by its late-fee category, and only money in", () => {
    const words = (description: string, amountCents = -3_900, pfc: string | null = null) =>
      givesLateFeeBack({ description, amountCents, pfc });
    expect(words("LATE FEE REVERSAL")).toBe(true);
    expect(words("REVERSAL OF LATE FEE")).toBe(true);
    expect(words("LATE FEE WAIVED")).toBe(true);
    expect(words("LATE PAYMENT", -3_900, "BANK_FEES_LATE_FEES")).toBe(true);
    expect(words("LATE FEE REVERSAL", 3_900)).toBe(false);
    expect(words("GROCERY REFUND")).toBe(false);
  });

  // The calendar sweep: fees on each day from Dec 28 to Jan 5 (a month end and the year end), a credit 0,
  // 1, 45 and 46 days on and one the day before; counted from the dates alone, as 3 pm and 7 pm Pacific.
  const SWEEP = Array.from({ length: 9 }, (_, i) => addDays("2026-12-28", i));
  const expected = (offset: number) => (offset >= 0 && offset <= FEE_REVERSAL_DAYS ? 0 : 3_900);

  for (const clock of ["2026-12-31T23:00:00Z", "2027-01-01T03:00:00Z"]) {
    it(`gives the same answer at ${clock} (3 pm and 7 pm in Los Angeles)`, () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(clock));
      for (const day of SWEEP) {
        for (const offset of [-1, 0, 1, FEE_REVERSAL_DAYS, FEE_REVERSAL_DAYS + 1]) {
          expect(left([fee(day)], [credit(addDays(day, offset))]), `${day} +${offset}`).toEqual([
            expected(offset),
          ]);
        }
      }
    });
  }
});

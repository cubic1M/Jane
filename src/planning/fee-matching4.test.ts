import { describe, expect, it, vi } from "vitest";
import { addDays } from "@/detection/units";
import { categorizeByRules } from "@/categorize/rules";
import {
  MERCHANT_REFUNDS,
  MUST_CANCEL,
  NOT_THE_BANKS,
  WRONG_KIND,
  type FeeCase,
} from "@/traps/__fixtures__/fee-credit-lines-4";
import { allocateFeeCredits, bankFeesYear, type FeeTx } from "./bank-fees";

// Matching fix 4 (walker 12-02 on 53af98e). Who a credit comes from and which kinds it names decide what it
// cancels: a shop's "SERVICE FEE REFUND" is the shop's even when its amount is a bank fee's, a credit for one
// kind of fee gives back only that kind, and "LATE FEE AND INTEREST REVERSAL" gives back the late fee. Each
// line is run as an uploaded line (Jane's own category), a linked bank's line under other bank fees, and a
// linked bank's line with no category.

const FEE_DAY = "2026-10-01";
const CREDIT_DAY = "2026-10-11";

const pfcOf = (description: string, amountCents: number): string | null =>
  categorizeByRules({ description, amountCents, hints: {} })?.detailed ?? null;

const SOURCES = [
  { name: "uploaded", pfc: (d: string, c: number) => pfcOf(d, c) },
  { name: "linked, other bank fees", pfc: () => "BANK_FEES_OTHER_BANK_FEES" as string | null },
  { name: "linked, no category", pfc: () => null as string | null },
] as const;

const fee = (description: string, cents: number, over: Partial<FeeTx> = {}): FeeTx => ({
  date: FEE_DAY,
  amountCents: cents,
  description,
  pfc: pfcOf(description, cents) ?? "BANK_FEES_OTHER_BANK_FEES",
  accountId: "chk",
  ...over,
});
const credit = (description: string, cents: number, source: number, over: Partial<FeeTx> = {}) =>
  ({
    date: CREDIT_DAY,
    amountCents: -cents,
    description,
    pfc: SOURCES[source]!.pfc(description, -cents),
    accountId: "chk",
    ...over,
  }) satisfies FeeTx;
const left = (txs: FeeTx[]) => allocateFeeCredits(txs).map((r) => r.leftCents);

describe("the bank's own refund of its own fee cancels it", () => {
  for (const [feeText, feeCents, creditText, creditCents] of MUST_CANCEL) {
    SOURCES.forEach((source, i) => {
      it(`${feeText} $${feeCents / 100} and "${creditText}" $${creditCents / 100} (${source.name})`, () => {
        const txs = [fee(feeText, feeCents), credit(creditText, creditCents, i)];
        expect(left(txs)).toEqual([0]);
        expect(bankFeesYear(txs, 3)).toBeNull();
      });
    });
  }
});

describe("a shop's or a company's refund leaves a bank fee owed, at the fee's own size and below", () => {
  const FEES: readonly FeeCase[] = [
    ["OVERDRAFT FEE", 3_400, "", 0],
    ["MONTHLY SERVICE FEE", 1_200, "", 0],
    ["LATE FEE", 3_900, "", 0],
  ];
  for (const text of MERCHANT_REFUNDS) {
    for (const [feeText, feeCents] of FEES) {
      for (const cents of [feeCents, Math.round(feeCents / 3)]) {
        SOURCES.forEach((source, i) => {
          it(`${feeText} $${feeCents / 100} and "${text}" $${cents / 100} (${source.name})`, () => {
            // A late fee's refund of its own kind by a named company is the one thing the late kind keeps (a
            // finance company's late fee given back), so a "late" line is not in this list.
            expect(left([fee(feeText, feeCents), credit(text, cents, i)])).toEqual([feeCents]);
          });
        });
      }
    }
  }
});

describe("income, interest and a refund of something else leave a bank fee owed", () => {
  for (const text of NOT_THE_BANKS) {
    for (const [feeText, feeCents] of [
      ["OVERDRAFT FEE", 3_400],
      ["MONTHLY SERVICE FEE", 1_200],
      ["LATE FEE", 3_900],
    ] as const) {
      for (const cents of [feeCents, 40_000]) {
        for (const i of [0, 2]) {
          it(`${feeText} $${feeCents / 100} and "${text}" $${cents / 100} (${SOURCES[i]!.name})`, () => {
            expect(left([fee(feeText, feeCents), credit(text, cents, i)])).toEqual([feeCents]);
          });
        }
      }
    }
  }
});

describe("a credit that names one kind of fee gives back only that kind", () => {
  for (const [feeText, feeCents, creditText, creditCents] of WRONG_KIND) {
    SOURCES.forEach((source, i) => {
      it(`${feeText} $${feeCents / 100} and "${creditText}" (${source.name})`, () => {
        expect(left([fee(feeText, feeCents), credit(creditText, creditCents, i)])).toEqual([
          feeCents,
        ]);
      });
    });
  }
  it("a credit of a kind goes to the fee of that kind when two fees are open", () => {
    const txs = [
      fee("OVERDRAFT FEE", 3_400),
      fee("MONTHLY SERVICE FEE", 3_400, { date: "2026-10-02" }),
      credit("SERVICE FEE REFUND", 3_400, 1),
    ];
    expect(left(txs)).toEqual([3_400, 0]);
  });
});

describe("a late fee and the interest on it given back in one line", () => {
  it("cancels the late fee, and the interest charge itself is never a fee", () => {
    for (const i of [0, 1, 2]) {
      const txs = [
        fee("LATE FEE", 3_900),
        { ...credit("LATE FEE AND INTEREST REVERSAL", 9_110, i) },
        fee("INTEREST CHARGE", 5_210, { pfc: "BANK_FEES_INTEREST_CHARGE" }),
      ];
      expect(left(txs.filter((t) => t.pfc !== "BANK_FEES_INTEREST_CHARGE"))).toEqual([0]);
      expect(bankFeesYear(txs, 3)).toBeNull();
    }
  });
  it("an interest reversal alone still leaves the late fee", () => {
    for (const i of [0, 1, 2])
      expect(left([fee("LATE FEE", 3_900), credit("INTEREST CHARGE REVERSAL", 2_500, i)])).toEqual([
        3_900,
      ]);
  });
  it("a late fee and interest reversal more than three times the late fee is no fee refund", () => {
    for (const i of [0, 1, 2])
      expect(
        left([fee("LATE FEE", 3_900), credit("LATE FEE AND INTEREST REVERSAL", 12_000, i)]),
      ).toEqual([3_900]);
  });
});

describe("a merchant's refund and the bank's give back differently on the same statement", () => {
  it("$12 service fee, a shop's $12 service fee refund and the bank's: the bank's one cancels it", () => {
    const txs = [
      fee("MONTHLY SERVICE FEE", 1_200),
      credit("DOORDASH SERVICE FEE REFUND", 1_200, 1),
      credit("SERVICE FEE REFUND", 1_200, 1, { date: "2026-10-12" }),
    ];
    // The shop's credit is set against no fee; the bank's takes the fee; the figure is nil.
    expect(left(txs)).toEqual([0]);
    expect(bankFeesYear(txs, 3)).toBeNull();
  });
});

// --- The hand example (PR body) ---------------------------------------------------------------------------

describe("the worked example, by hand and by the code", () => {
  // On checking: a $34 overdraft fee (Oct 1), a $12 monthly service fee (Oct 3), a shop's $34 "DOORDASH SERVICE
  // FEE REFUND" (Oct 11) and the bank's own $12 "SERVICE FEE REFUND" (Oct 12). On the card: a $39 late fee
  // (Oct 15) and "LATE FEE AND INTEREST REVERSAL" for $91.10, the $39 fee and $52.10 of interest (Oct 20).
  // By hand: the shop's credit is a payee's and a service-fee credit never gives back an overdraft fee, so
  // the $34 stays; the bank's $12 gives the service fee back; the reversal names the late fee and is less
  // than 3 x $39 = $117.00, so the $39 is given back and the $52.10 of interest was never a fee. What is paid:
  // $34.00 on checking, nothing on the card, $34.00 in all, and one fee counts once, so $34.00 a year.
  it("adds up to $34.00 in one fee, $34.00 a year, on checking only", () => {
    for (const i of [0, 1, 2]) {
      const txs: FeeTx[] = [
        fee("OVERDRAFT FEE", 3_400, { date: "2026-10-01" }),
        fee("MONTHLY SERVICE FEE", 1_200, { date: "2026-10-03" }),
        credit("DOORDASH SERVICE FEE REFUND", 3_400, i, { date: "2026-10-11" }),
        credit("SERVICE FEE REFUND", 1_200, i, { date: "2026-10-12" }),
        fee("LATE FEE", 3_900, { date: "2026-10-15", accountId: "card" }),
        credit("LATE FEE AND INTEREST REVERSAL", 9_110, i, {
          date: "2026-10-20",
          accountId: "card",
        }),
      ];
      const year = bankFeesYear(txs, 3);
      expect(year?.seenCents).toBe(3_400);
      expect(year?.yearCents).toBe(3_400);
      expect(year?.count).toBe(1);
      expect(left(txs)).toEqual([3_400, 0, 0]);
    }
  });
});

// --- Calendar: Nov 28 to Jan 3, and Feb 27 to Mar 2 of a non-leap and a leap year, at 3 pm and 7 pm Pacific ---

describe("frozen calendar sweep: the same person reads the same either side of UTC midnight", () => {
  const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
  const SWEEP = [...days("2026-11-28", 37), ...days("2027-02-27", 4), ...days("2028-02-27", 4)];
  const clocks = ["2026-12-31T23:00:00Z", "2027-01-01T03:00:00Z"];
  const answers: Record<string, number[][]> = {};
  for (const clock of clocks) {
    it(`at ${clock} a shop's refund never cancels, and the bank's late fee and interest reversal does, on every day`, () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(clock));
      const out: number[][] = [];
      for (const day of SWEEP) {
        const at = (offset: number) => addDays(day, offset);
        out.push([
          ...left([
            fee("MONTHLY SERVICE FEE", 1_200, { date: day }),
            credit("DOORDASH SERVICE FEE REFUND", 1_200, 1, { date: at(3) }),
          ]),
          ...left([
            fee("LATE FEE", 3_900, { date: day }),
            credit("LATE FEE AND INTEREST REVERSAL", 3_900, 1, { date: at(3) }),
          ]),
          ...left([
            fee("LATE FEE", 3_900, { date: day }),
            credit("LATE FEE AND INTEREST REVERSAL", 3_900, 1, { date: at(46) }),
          ]),
        ]);
      }
      vi.useRealTimers();
      answers[clock] = out;
      for (const row of out) expect(row).toEqual([1_200, 0, 3_900]);
    });
  }
  it("3 pm and 7 pm agree", () => {
    const read = (clock: string) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(clock));
      const out = SWEEP.map((day) => [
        ...left([
          fee("MONTHLY SERVICE FEE", 1_200, { date: day }),
          credit("DOORDASH SERVICE FEE REFUND", 1_200, 1, { date: addDays(day, 3) }),
        ]),
        ...left([
          fee("LATE FEE", 3_900, { date: day }),
          credit("LATE FEE AND INTEREST REVERSAL", 3_900, 1, { date: addDays(day, 3) }),
        ]),
      ]);
      vi.useRealTimers();
      return out;
    };
    const first = read(clocks[0]!);
    expect(first.length).toBe(SWEEP.length);
    expect(read(clocks[1]!)).toEqual(first);
    void answers;
  });
  it("interest named before the fee refunds the interest alone; a returned check is an NSF fee", () => {
    for (const i of [0, 1, 2]) {
      expect(
        left([fee("LATE FEE", 3_900), credit("INTEREST ON LATE FEE REFUND", 3_900, i)]),
      ).toEqual([3_900]);
      for (const [feeText, cents] of [
        ["LATE FEE", 3_900],
        ["OVERDRAFT FEE", 3_400],
      ] as const)
        expect(
          left([fee(feeText, cents), credit("RETURNED CHECK FEE REFUND", cents, i)]),
          feeText,
        ).toEqual([cents]);
      expect(
        left([fee("RETURNED ITEM FEE", 3_400), credit("RETURNED CHECK FEE REFUND", 3_400, i)]),
      ).toEqual([0]);
    }
  });
  it("a bank's name with an s on it, and interest on an overdraft, read as they should", () => {
    expect(
      left([fee("MONTHLY SERVICE FEE", 1_200), credit("BARCLAYS SERVICE FEE REFUND", 1_200, 1)]),
    ).toEqual([0]);
    for (const i of [0, 1, 2])
      expect(
        left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT INTEREST CHARGE REFUND", 3_400, i)]),
      ).toEqual([3_400]);
  });
});

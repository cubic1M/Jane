import { describe, expect, it } from "vitest";
import { categorizeByRules } from "@/categorize/rules";
import { allocateFeeCredits, bankFeesYear, type FeeTx } from "./bank-fees";

// Walker 12-01 on f305334 (HOLD): fees the bank gave back counted as paid again for wordings production
// nets, and an interest reversal cancelled an unpaid late fee. Two tables: every wording that nets, and
// every near miss that must not, each as an uploaded-statement line (Jane's own category) and as a linked
// bank's line (filed under other bank fees, or under no category).

const DAY = "2026-10-01";
const CREDIT_DAY = "2026-10-11";

const pfcOf = (description: string, amountCents: number): string | null =>
  categorizeByRules({ description, amountCents, hints: {} })?.detailed ?? null;

// The credit as each source files it.
const SOURCES = [
  { name: "uploaded", pfc: (d: string, c: number) => pfcOf(d, c) },
  { name: "linked, other bank fees", pfc: () => "BANK_FEES_OTHER_BANK_FEES" },
  { name: "linked, no category", pfc: () => null },
] as const;

function lines(feeDescription: string, cents: number, creditDescription: string, source: number) {
  const fee: FeeTx = {
    date: DAY,
    amountCents: cents,
    description: feeDescription,
    pfc: pfcOf(feeDescription, cents),
    accountId: "card",
  };
  const credit: FeeTx = {
    date: CREDIT_DAY,
    amountCents: -cents,
    description: creditDescription,
    pfc: SOURCES[source]!.pfc(creditDescription, -cents),
    accountId: "card",
  };
  return [fee, credit];
}

// The fee, its size, and the wordings that give it back.
const MUST_NET: readonly (readonly [fee: string, cents: number, credits: readonly string[]])[] = [
  [
    "LATE PAYMENT FEE",
    3_900,
    [
      "LATE FEE REVERSAL",
      "LATE FEE REFUND",
      "LATE FEE REVERSED",
      "LATE FEE REBATE",
      "LATE PAYMENT FEE REVERSAL",
      "FEE REVERSAL",
      "LATE FEE CREDIT",
      "LATE FEE ADJUSTMENT",
      "LATE FEE WAIVED",
      "REVERSAL OF LATE FEE",
      "COURTESY REFUND LATE FEE",
      "BANK FEE REFUND",
      "COURTESY FEE REVERSAL",
      "FEE REVERSAL - THANK YOU",
      "FEE REVERSAL REF 447192",
      "CHASE AUTO FINANCE LATE FEE REFUND",
    ],
  ],
  [
    "ANNUAL MEMBERSHIP FEE",
    9_500,
    ["ANNUAL MEMBERSHIP FEE REVERSAL", "ANNUAL FEE REVERSAL", "ANNUAL FEE REFUND", "FEE REVERSAL"],
  ],
  [
    "MONTHLY SERVICE FEE",
    1_200,
    [
      "SERVICE FEE REFUND",
      "Service Fee Refund",
      "MONTHLY SERVICE FEE REVERSAL",
      "MONTHLY MAINTENANCE FEE REFUND",
      "SERVICE CHARGE REFUND",
      "FEE REVERSAL",
    ],
  ],
  ["PAPER STATEMENT FEE", 300, ["PAPER STATEMENT FEE REVERSAL", "STATEMENT FEE REFUND"]],
  [
    "OVERDRAFT FEE",
    3_400,
    [
      "OVERDRAFT FEE REVERSAL",
      "OVERDRAFT FEE REFUND",
      "OD FEE CREDIT",
      "UNIVERSITY CREDIT UNION OVERDRAFT FEE REFUND",
      "STANFORD FCU OVERDRAFT FEE REVERSAL",
    ],
  ],
  ["NSF FEE", 3_400, ["NSF FEE REVERSAL", "RETURNED ITEM FEE REFUND"]],
  ["NON-CHASE ATM FEE", 300, ["ATM FEE REFUND", "ATM FEE REVERSAL"]],
  ["FOREIGN TRANSACTION FEE", 300, ["FOREIGN TRANSACTION FEE REFUND"]],
  ["CASH ADVANCE FEE", 1_000, ["CASH ADVANCE FEE REVERSAL"]],
];

describe("a fee given back, as production nets it, still nets", () => {
  for (const [fee, cents, credits] of MUST_NET) {
    for (const credit of credits) {
      SOURCES.forEach((source, i) => {
        it(`${fee} $${cents / 100} and "${credit}" (${source.name}): none paid`, () => {
          expect(bankFeesYear(lines(fee, cents, credit, i), 3)).toBeNull();
          const rows = allocateFeeCredits(lines(fee, cents, credit, i));
          expect(rows.map((r) => r.leftCents)).toEqual([0]);
        });
      });
    }
  }
});

// A late fee ($39) and something that gives it nothing back.
const MUST_NOT_NET: readonly (readonly [credit: string, pfcOverride?: string])[] = [
  ["TUITION FEE REFUND"],
  ["STANFORD TUITION FEE REFUND"],
  ["REGISTRATION FEE REFUND"],
  ["APPLICATION FEE REFUND"],
  ["BOOKING FEE REFUNDED"],
  ["ENROLLMENT FEE REFUND"],
  ["GYM ANNUAL MEMBERSHIP FEE REFUND"],
  ["PLANET FITNESS MEMBERSHIP FEE REFUND"],
  ["DELIVERY SERVICE FEE REFUND"],
  ["FEE REFUND FOR TUITION"],
  ["TUITION LATE FEE REFUND"],
  ["TUITION FEE REFUND BANK TRANSFER"],
  ["EARNIN FEE REFUND"],
  ["BOOKING SERVICE CHARGE REFUND"],
  ["STRIPE PROCESSING FEE REFUND"],
  ["INTEREST CHARGE REVERSAL"],
  ["FINANCE CHARGE ADJUSTMENT"],
  ["FINANCE-CHARGE REVERSAL"],
  ["INTEREST CHARGE REFUND", "BANK_FEES_INTEREST_CHARGE"],
  ["OVERDRAFT FEE REVERSAL"],
  ["ATM FEE REFUND"],
];

describe("what is not a bank fee given back leaves the late fee owed", () => {
  for (const [credit, override] of MUST_NOT_NET) {
    SOURCES.forEach((source, i) => {
      it(`$39 late fee and "${credit}" (${source.name}): still owed`, () => {
        const [fee, c] = lines("LATE PAYMENT FEE", 3_900, credit, i);
        const rows = allocateFeeCredits([fee!, override ? { ...c!, pfc: override } : c!]);
        expect(rows.map((r) => r.leftCents)).toEqual([3_900]);
      });
    });
  }
});

it("a grocery refund filed under no fee category cancels nothing", () => {
  const [fee, c] = lines("LATE PAYMENT FEE", 3_900, "GROCERY REFUND", 2);
  expect(allocateFeeCredits([fee!, c!]).map((r) => r.leftCents)).toEqual([3_900]);
});

// CodeRabbit on #2491: a $39 service-fee refund is not a late fee's when a service fee is there to take it.
it("a service fee's refund is not a late fee's, even when it is the late fee's exact size", () => {
  const rows = allocateFeeCredits([
    {
      date: "2026-09-01",
      amountCents: 3_900,
      description: "LATE PAYMENT FEE",
      pfc: "BANK_FEES_LATE_FEES",
      accountId: "card",
    },
    {
      date: "2026-09-05",
      amountCents: 1_200,
      description: "MONTHLY SERVICE FEE",
      pfc: "BANK_FEES_OTHER_BANK_FEES",
      accountId: "card",
    },
    {
      date: "2026-09-10",
      amountCents: -3_900,
      description: "SERVICE FEE REFUND",
      pfc: "BANK_FEES_OTHER_BANK_FEES",
      accountId: "card",
    },
  ]);
  // A $39 credit is more than the $12 service fee it names: it is not that fee's refund, and not the late fee's.
  expect(rows.map((r) => r.leftCents)).toEqual([3_900, 1_200]);
});

import { describe, expect, it } from "vitest";
import { categorizeByRules } from "@/categorize/rules";
import { allocateFeeCredits, bankFeesYear, type FeeTx } from "./bank-fees";

// Walker 12-01 on 20a850350 (HOLD, item 2) and the "matching fix 3" red team. A credit cancels a fee only
// when (1) its words or category say a BANK fee was given back, (2) its amount fits the fee (or the open
// fees of its kind, when one line gives several back), (3) what it says it refunds is not something else
// (the words in front of "fee", never an account, street, branch or card name), (4) same account, on or
// after the fee, inside the window. Each table line is run as an uploaded line (Jane's own category), a
// linked bank's line under other bank fees, and a linked bank's line with no category.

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
  pfc: pfcOf(description, cents),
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

// --- Must net: a bank's own refund, whatever its text holds ---------------------------------------

// [fee, cents, credit wordings]. Walker "b": a hard category, or a kind named in front of "fee", wins over
// words that only sit in an account, street, branch, ticket or card name.
const MUST_NET: readonly (readonly [fee: string, cents: number, credits: readonly string[]])[] = [
  [
    "MONTHLY SERVICE FEE",
    1_200,
    [
      "COLLEGE CHECKING MONTHLY FEE REFUND",
      "INTEREST CHECKING SERVICE FEE REVERSAL",
      "UNIVERSITY CHECKING ACCOUNT SERVICE FEE REFUND",
      "COLLEGE SAVINGS ACCOUNT MAINTENANCE FEE REVERSAL",
      "STUDENT CHECKING MONTHLY SERVICE FEE REFUND",
      "SCHOOL ST BRANCH MONTHLY SERVICE FEE REFUND",
      "CLUB CARD SERVICE FEE REFUND",
      "SERVICE FEE REFUND UNIVERSITY AVE",
      "MONTHLY FEE REFUND TICKET 55120",
      "SERVICE FEE REVERSAL - DELIVERY OF STATEMENT",
    ],
  ],
  [
    "NON-CHASE ATM FEE",
    300,
    [
      "ATM FEE REBATE UNIVERSITY AVE PALO ALTO",
      "ATM FEE REFUND COLLEGE AVE BRANCH",
      "ATM FEE REVERSAL SCHOOL ST",
      "ATM FEE REFUND GYM ROAD",
      "ATM FEE REIMBURSEMENT CLUB 880",
    ],
  ],
  [
    "OVERDRAFT FEE",
    3_400,
    [
      "OVERDRAFT FEE REFUND TICKET 44719",
      "REVERSAL OVERDRAFT FEE SCHOOL ST BRANCH",
      "OVERDRAFT FEE REFUND DELIVERY BRANCH",
      "OVERDRAFT FEE CREDIT UNIVERSITY BLVD",
      "COLLEGE CHECKING OVERDRAFT FEE REFUND",
      "UNIVERSITY FCU OVERDRAFT FEE REVERSAL",
      "SCHOOLS FIRST FCU OVERDRAFT FEE REFUND",
      "OD FEE CREDIT CLUB ST BRANCH",
      "OVERDRAFT FEE REFUND BOOKING REF 91811",
    ],
  ],
  [
    "LATE PAYMENT FEE",
    3_900,
    [
      "LATE FEE REVERSAL - DELIVERY OF STATEMENT",
      "LATE FEE REFUND UNIVERSITY AVE BRANCH",
      "LATE FEE REVERSAL ONLINE BOOKING CENTER",
      "CHASE UNIVERSITY CARD LATE FEE REFUND",
      "LATE FEE WAIVED CLUB ST",
    ],
  ],
  [
    "ANNUAL FEE",
    9_500,
    [
      "ANNUAL FEE REFUND UNITED CLUB CARD",
      "CLUB CARD ANNUAL FEE REFUND",
      "UNIVERSITY CARD ANNUAL FEE REVERSAL",
      "ANNUAL FEE REVERSAL COLLEGE AVE",
    ],
  ],
  [
    "ANNUAL MEMBERSHIP FEE",
    9_500,
    [
      "MEMBERSHIP FEE CREDIT",
      "MEMBERSHIP FEE REFUND",
      "ANNUAL MEMBERSHIP FEE REVERSAL",
      "ANNUAL MEMBERSHIP FEE CREDIT UNIVERSITY CARD",
    ],
  ],
  [
    "SERVICE CHARGE",
    800,
    [
      "SERVICE CHARGE REFUND",
      "MONTHLY MAINTENANCE FEE WAIVER",
      "CREDIT FOR SERVICE CHARGE",
      "FEE WAIVED",
    ],
  ],
  [
    "OVERDRAFT PROTECTION TRANSFER FEE",
    1_200,
    [
      "OVERDRAFT PROTECTION TRANSFER FEE REFUND",
      "OVERDRAFT PROTECTION FEE CREDIT",
      "NSF/OD FEE REFUND",
    ],
  ],
  ["WIRE FEE", 2_500, ["WIRE FEE REFUND", "REFUND OF WIRE FEE", "BANK FEE ADJUSTMENT"]],
  ["NSF FEE", 3_400, ["NSF FEE REVERSAL SCHOOL ST", "RETURNED ITEM FEE REFUND CLUB ST BRANCH"]],
  ["FOREIGN TRANSACTION FEE", 300, ["FOREIGN TRANSACTION FEE REFUND UNIVERSITY CARD"]],
  ["CASH ADVANCE FEE", 1_000, ["CASH ADVANCE FEE REVERSAL COLLEGE AVE"]],
];

describe("a bank's refund nets even when its text holds a school, club, ticket or delivery word", () => {
  for (const [feeText, cents, credits] of MUST_NET) {
    for (const text of credits) {
      SOURCES.forEach((source, i) => {
        it(`${feeText} $${cents / 100} and "${text}" (${source.name})`, () => {
          const txs = [fee(feeText, cents), credit(text, cents, i)];
          expect(left(txs)).toEqual([0]);
          expect(bankFeesYear(txs, 3)).toBeNull();
        });
      });
    }
  }
});

// --- Must not net: income, and refunds of something that is not a bank fee ---------------------------

// A $34 overdraft fee is owed. None of these, at their own amount or at the fee's, gives it back.
const INCOME: readonly string[] = [
  "ACH CREDIT SMITH CO CONSULTING FEE",
  "WIRE CREDIT SPEAKING FEE",
  "ACH CREDIT DIRECTOR FEES",
  "MOBILE DEPOSIT CREDIT TUTORING FEE",
  "CONSULTING FEE ADJUSTMENT",
  "ACH CREDIT ACME SERVICE FEE",
  "WIRE CREDIT LEGAL FEE REIMBURSEMENT",
  "ACH CREDIT ARTIST BOOKING FEE",
  "DIRECT DEPOSIT CREDIT PIANO LESSON FEE",
  "ZELLE FROM J SMITH TUTORING FEE CREDIT",
  "REMOTE DEPOSIT CREDIT HONORARIUM FEE",
  "ACH CREDIT FINDERS FEE ADJUSTMENT",
  "WIRE CREDIT CONSULTING FEES",
  "ACH CREDIT PAYROLL ADJUSTMENT",
  "SPEAKING FEE ADJUSTMENT",
  "BOARD FEES CREDIT",
  "CREDIT CARD PAYMENT REFUND",
  "ADJUSTMENT",
  "CREDIT",
  "PAYMENT ADJUSTMENT",
  "SALARY CREDIT FEE BONUS",
];

// Refunds of something that is not a bank fee: also when a bank files them under other bank fees.
const OTHER_REFUNDS: readonly string[] = [
  "TUITION FEE REFUND",
  "STANFORD TUITION FEE REFUND",
  "REGISTRATION FEE REFUND",
  "APPLICATION FEE REFUND",
  "BOOKING FEE REFUNDED",
  "ENROLLMENT FEE REFUND",
  "GYM MEMBERSHIP FEE REFUND",
  "PLANET FITNESS ANNUAL MEMBERSHIP FEE REFUND",
  "DELIVERY FEE REFUND DOORDASH",
  "TICKET FEE REFUND TICKETMASTER",
  "UNIVERSITY CLUB DUES FEE REFUND",
  "SCHOOL LUNCH FEE REFUND",
  "COLLEGE APPLICATION FEE CREDIT",
  "STRIPE PROCESSING FEE REFUND",
  "PAYPAL FEE REFUND",
  "SQUARE FEE ADJUSTMENT",
  "FEE REFUND FOR TUITION",
  "TUITION OVERDRAFT FEE REFUND",
  "INTEREST CHARGE REVERSAL",
  "FINANCE CHARGE ADJUSTMENT",
  "INTEREST FEE CREDIT",
  "MEMBERSHIP REFUND",
  "SHIPPING FEE REFUND",
  "RESTOCKING FEE CREDIT",
  "CHANGE FEE REFUND AIRLINE",
  "DOCTOR VISIT FEE REFUND",
  "PROCESSING FEE REFUND AMAZON",
  "LEGAL FEES REFUND",
];

describe("income and other refunds leave a $34 overdraft fee owed, at any amount", () => {
  const cases = [
    ...INCOME.map((t) => [t, [0, 2]] as const),
    ...OTHER_REFUNDS.map((t) => [t, [0, 1, 2]] as const),
  ];
  for (const [text, sources] of cases) {
    for (const cents of [3_400, 40_000, 1_200]) {
      for (const i of sources) {
        it(`"${text}" $${cents / 100} (${SOURCES[i]!.name}) cancels nothing`, () => {
          expect(left([fee("OVERDRAFT FEE", 3_400), credit(text, cents, i)])).toEqual([3_400]);
        });
      }
    }
  }
});

// --- Amount fits ------------------------------------------------------------------------------------

describe("the amount decides: no more than the fee, or than the open fees of its kind", () => {
  it("a credit larger than the fee cancels nothing, even worded as a refund of it", () => {
    for (const i of [0, 1, 2]) {
      expect(left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT FEE REFUND", 3_500, i)])).toEqual(
        [3_400],
      );
      expect(
        left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT FEE REFUND", 40_000, i)]),
      ).toEqual([3_400]);
    }
  });
  it("one line giving several back cancels them when it is at most their sum", () => {
    for (const i of [0, 1, 2]) {
      const two = [
        fee("OVERDRAFT FEE", 3_400),
        fee("OVERDRAFT FEE", 3_400, { date: "2026-10-03" }),
      ];
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 6_800, i)])).toEqual([0, 0]);
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 5_000, i)])).toEqual([0, 1_800]);
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 6_801, i)])).toEqual([3_400, 3_400]);
    }
  });
  it("a several-fee credit counts only the fees of its own kind and window", () => {
    const mixed = [
      fee("OVERDRAFT FEE", 3_400),
      fee("OVERDRAFT FEE", 3_400, { date: "2026-10-03" }),
      fee("LATE PAYMENT FEE", 3_900, { date: "2026-10-04" }),
    ];
    // $68 is the two overdraft fees; the late fee stays owed.
    expect(left([...mixed, credit("OVERDRAFT FEE REFUND", 6_800, 0)])).toEqual([0, 0, 3_900]);
    // $107 is more than the two overdraft fees: it is not the late fee's either.
    expect(left([...mixed, credit("OVERDRAFT FEE REFUND", 10_700, 0)])).toEqual([
      3_400, 3_400, 3_900,
    ]);
  });
  it("a part credit comes off the fee once and the bank-fee figure counts the rest", () => {
    const txs = [fee("MONTHLY SERVICE FEE", 1_200), credit("SERVICE FEE REFUND", 1_000, 0)];
    expect(left(txs)).toEqual([200]);
    expect(bankFeesYear(txs, 1)?.seenCents).toBe(200);
  });
  it("a several-fee credit that leaves part of a fee counts the part once in the figure", () => {
    const txs = [
      fee("OVERDRAFT FEE", 3_400),
      fee("OVERDRAFT FEE", 3_400, { date: "2026-10-03" }),
      credit("OVERDRAFT FEE REFUND", 5_000, 0),
    ];
    expect(bankFeesYear(txs, 1)?.seenCents).toBe(1_800);
  });
});

// --- Account, order, window ---------------------------------------------------------------------------

describe("same account, on or after the fee, inside the window", () => {
  it("never a refund on another account, before the fee, or after the window", () => {
    for (const i of [0, 1, 2]) {
      const f = fee("OVERDRAFT FEE", 3_400);
      expect(left([f, credit("OVERDRAFT FEE REFUND", 3_400, i, { accountId: "card" })])).toEqual([
        3_400,
      ]);
      expect(left([f, credit("OVERDRAFT FEE REFUND", 3_400, i, { date: "2026-09-30" })])).toEqual([
        3_400,
      ]);
      expect(left([f, credit("OVERDRAFT FEE REFUND", 3_400, i, { date: "2026-11-16" })])).toEqual([
        3_400,
      ]);
      expect(left([f, credit("OVERDRAFT FEE REFUND", 3_400, i, { date: "2026-11-15" })])).toEqual([
        0,
      ]);
    }
  });
});

// --- The fee a non-bank word names ------------------------------------------------------------------

describe("a word that names what was refunded cancels only a fee that names it too", () => {
  it("membership credit cancels a membership fee, a gym's does not", () => {
    expect(
      left([fee("ANNUAL MEMBERSHIP FEE", 9_500), credit("MEMBERSHIP FEE CREDIT", 9_500, 0)]),
    ).toEqual([0]);
    expect(left([fee("ANNUAL FEE", 9_500), credit("GYM MEMBERSHIP FEE REFUND", 9_500, 0)])).toEqual(
      [9_500],
    );
  });
  it("a school's late fee refund is not a bank late fee's", () => {
    expect(
      left([fee("LATE PAYMENT FEE", 3_900), credit("TUITION LATE FEE REFUND", 3_900, 0)]),
    ).toEqual([3_900]);
  });
});

// --- The walker's own two screens ---------------------------------------------------------------------

describe("walker 12-01 on 20a850350", () => {
  it("2a: two $34 overdraft fees and two $400 consulting-fee deposits read $68.00 in fees", () => {
    for (const source of [0, 2]) {
      const txs = [
        fee("OVERDRAFT FEE", 3_400),
        fee("OVERDRAFT FEE", 3_400, { date: "2026-10-05" }),
        credit("ACH CREDIT SMITH CO CONSULTING FEE", 40_000, source),
        credit("ACH CREDIT SMITH CO CONSULTING FEE", 40_000, source, { date: "2026-10-20" }),
      ];
      expect(bankFeesYear(txs, 3)).toMatchObject({ seenCents: 6_800, count: 2 });
    }
  });
  it("2b: a $12 fee back as COLLEGE CHECKING MONTHLY FEE REFUND and a $3 ATM fee back as ATM FEE REBATE UNIVERSITY AVE", () => {
    for (const source of [0, 1, 2]) {
      const txs = [
        fee("MONTHLY SERVICE FEE", 1_200),
        fee("NON-CHASE ATM FEE", 300),
        credit("COLLEGE CHECKING MONTHLY FEE REFUND", 1_200, source),
        credit("ATM FEE REBATE UNIVERSITY AVE PALO ALTO", 300, source),
      ];
      expect(bankFeesYear(txs, 3), `source ${source}`).toBeNull();
    }
  });
});

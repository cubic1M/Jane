import { describe, expect, it } from "vitest";
import { categorizeByRules } from "@/categorize/rules";
import { INCOME, MUST_NET, OTHER_REFUNDS } from "@/traps/__fixtures__/fee-credit-names";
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

// [fee, cents, credit wordings] (src/traps/__fixtures__/fee-credit-names.ts). Walker "b": the kind named in front of
// "fee" wins over words that only sit in an account, street, branch, ticket or card name.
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
  it("a credit that names the fee's kind cancels it even when larger, up to a few times the biggest fee", () => {
    for (const i of [0, 1, 2]) {
      // $78 for one $39 late fee: the other $39 was before the data. The excess is not used.
      expect(left([fee("LATE PAYMENT FEE", 3_900), credit("LATE FEE REFUND", 7_800, i)])).toEqual([
        0,
      ]);
      expect(left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT FEE REFUND", 3_500, i)])).toEqual(
        [0],
      );
      // Three times the biggest fee is the line; one cent more is not a fee refund.
      expect(
        left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT FEE REFUND", 10_200, i)]),
      ).toEqual([0]);
      expect(
        left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT FEE REFUND", 10_201, i)]),
      ).toEqual([3_400]);
      expect(
        left([fee("OVERDRAFT FEE", 3_400), credit("OVERDRAFT FEE REFUND", 40_000, i)]),
      ).toEqual([3_400]);
      expect(left([fee("LATE PAYMENT FEE", 3_900), credit("LATE FEE REFUND", 250_000, i)])).toEqual(
        [3_900],
      );
    }
  });
  it("a credit that names no kind, or another kind, must fit", () => {
    for (const i of [0, 1, 2]) {
      expect(left([fee("OVERDRAFT FEE", 3_400), credit("FEE REVERSAL", 3_500, i)])).toEqual([
        3_400,
      ]);
      expect(
        left([fee("LATE PAYMENT FEE", 3_900), credit("OVERDRAFT FEE REFUND", 7_800, i)]),
      ).toEqual([3_900]);
      expect(
        left([fee("LATE PAYMENT FEE", 3_900), credit("SERVICE FEE REFUND", 4_000, i)]),
      ).toEqual([3_900]);
    }
    // Money in that merely says late fee, with no word for giving it back, is income.
    for (const i of [0, 2])
      expect(
        left([
          fee("LATE PAYMENT FEE", 3_900),
          credit("ACH CREDIT LATE FEE SETTLEMENT", 250_000, i),
        ]),
      ).toEqual([3_900]);
  });
  it("one line giving several back cancels them when it is at most their sum", () => {
    for (const i of [0, 1, 2]) {
      const two = [
        fee("OVERDRAFT FEE", 3_400),
        fee("OVERDRAFT FEE", 3_400, { date: "2026-10-03" }),
      ];
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 6_800, i)])).toEqual([0, 0]);
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 5_000, i)])).toEqual([0, 1_800]);
      // Larger than both: the kind is named, so both go (a fee before the data), up to 3 x the biggest.
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 6_801, i)])).toEqual([0, 0]);
      expect(left([...two, credit("OVERDRAFT FEE REFUND", 10_201, i)])).toEqual([3_400, 3_400]);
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

// CodeRabbit on the first push.
describe("what a refund says it is for, and whose fees are already closed", () => {
  it("a refund 'for' something that is no bank fee kind cancels no bank fee, in any category", () => {
    for (const text of [
      "FEE REFUND FOR SHIPPING",
      "FEE REVERSAL FOR ORDER 4471 SHIPPING",
      "REFUND OF FEE FOR PARKING",
    ])
      for (const i of [0, 1, 2])
        expect(left([fee("OVERDRAFT FEE", 3_400), credit(text, 3_400, i)]), `${text} ${i}`).toEqual(
          [3_400],
        );
    expect(
      left([fee("OVERDRAFT FEE", 3_400), credit("FEE REFUND FOR OVERDRAFT", 3_400, 2)]),
    ).toEqual([0]);
    expect(left([fee("OVERDRAFT FEE", 3_400), credit("FEE REFUND REF 4471", 3_400, 2)])).toEqual([
      0,
    ]);
  });
  it("a second refund of a kind whose fee is already closed does not fall to another kind", () => {
    const txs = [
      fee("LATE PAYMENT FEE", 3_900),
      fee("MONTHLY SERVICE FEE", 1_200),
      credit("SERVICE FEE REFUND", 1_200, 0),
      credit("SERVICE FEE REFUND", 3_900, 0, { date: "2026-10-12" }),
    ];
    expect(left(txs)).toEqual([3_900, 0]);
  });
});

// CodeRabbit on the first push, round two.
describe("kind words touch the noun, deposits stay deposits, 'for' reaches far, one kind at a time", () => {
  it("a kind word across another noun is no kind: MONTHLY PARKING FEE REFUND clears no service fee", () => {
    for (const i of [0, 1, 2])
      expect(
        left([fee("MONTHLY SERVICE FEE", 1_200), credit("MONTHLY PARKING FEE REFUND", 1_200, i)]),
        `source ${i}`,
      ).toEqual([1_200]);
    expect(
      left([fee("MONTHLY SERVICE FEE", 1_200), credit("MONTHLY SERVICE FEE REFUND", 1_200, 2)]),
    ).toEqual([0]);
    expect(
      left([fee("LATE PAYMENT FEE", 3_900), credit("LATE PAYMENT FEE REVERSAL", 3_900, 2)]),
    ).toEqual([0]);
  });
  it("a deposit's own wording is not a refund under other bank fees either", () => {
    for (const text of ["ACH CREDIT ACME SERVICE FEE", "WIRE CREDIT MONTHLY SERVICE FEE"])
      expect(left([fee("MONTHLY SERVICE FEE", 1_200), credit(text, 1_200, 1)]), text).toEqual([
        1_200,
      ]);
    expect(
      left([fee("MONTHLY SERVICE FEE", 1_200), credit("ACH CREDIT SERVICE FEE REFUND", 1_200, 1)]),
    ).toEqual([0]);
  });
  it("a 'for' phrase after other return words still names what was refunded", () => {
    for (const i of [0, 1, 2])
      expect(
        left([
          fee("OVERDRAFT FEE", 3_400),
          credit("OVERDRAFT FEE REFUND ISSUED FOR TUITION", 3_400, i),
        ]),
        `source ${i}`,
      ).toEqual([3_400]);
  });
  it("one credit never clears fees of two kinds together", () => {
    const txs = [
      fee("OVERDRAFT FEE", 3_400),
      fee("NON-CHASE ATM FEE", 300, { date: "2026-10-02" }),
      credit("FEE REFUND", 3_700, 2),
    ];
    expect(left(txs)).toEqual([3_400, 300]);
    const twoOverdraft = [
      fee("OVERDRAFT FEE", 3_400),
      fee("OVERDRAFT FEE", 3_400, { date: "2026-10-02" }),
      credit("FEE REFUND", 6_800, 2),
    ];
    expect(left(twoOverdraft)).toEqual([0, 0]);
  });
  it("INSUFFICIENT FUNDS FEE REFUND repays an insufficient funds fee, in any source", () => {
    for (const i of [0, 1, 2])
      expect(
        left([
          fee("INSUFFICIENT FUNDS FEE", 3_400),
          credit("INSUFFICIENT FUNDS FEE REFUND", 3_400, i),
        ]),
        `source ${i}`,
      ).toEqual([0]);
  });
  it("a for-phrase that only names an account is no subject", () => {
    for (const i of [0, 1, 2])
      expect(
        left([
          fee("OVERDRAFT FEE", 3_400),
          credit("OVERDRAFT FEE REFUND ISSUED FOR ACCT 1234", 3_400, i),
        ]),
        `source ${i}`,
      ).toEqual([0]);
  });
  it("an address word after 'for' is skipped, the item it leads to is the subject", () => {
    for (const i of [0, 1, 2])
      expect(
        left([fee("OVERDRAFT FEE", 3_400), credit("FEE REFUND FOR STREET PARKING", 3_400, i)]),
        `source ${i}`,
      ).toEqual([3_400]);
  });
  it("an account reference after 'for' ends the phrase; a number before the item is skipped", () => {
    for (const i of [0, 1, 2]) {
      expect(
        left([
          fee("OVERDRAFT FEE", 3_400),
          credit("OVERDRAFT FEE REFUND FOR ACCT ABC123", 3_400, i),
        ]),
        `acct ${i}`,
      ).toEqual([0]);
      expect(
        left([
          fee("OVERDRAFT FEE", 3_400),
          credit("OVERDRAFT FEE REFUND FOR 2025 TUITION", 3_400, i),
        ]),
        `year ${i}`,
      ).toEqual([3_400]);
    }
  });
});

import { categorizeByRules } from "@/categorize/rules";
import { addDays } from "@/detection/units";
import type { ProfileInput } from "@/profile/build";
import { SAMPLE_TODAY, inputFor } from "@/profile/sample";

// Trap people for two walker faults (12-01): a late fee given back still read as paid, and a credit
// of the wrong date or account cancelled an unpaid fee. Made-up people on the renter's facts with only
// the lines given (as detector-traps.ts's `made`, kept apart so it stays out of that file).

type Line = {
  daysAgo: number;
  cents: number;
  description: string;
  // The account: the card (default) or the checking account.
  on?: "card" | "checking";
  // The category: from Jane's own rules for an uploaded line, as given for a linked bank's line.
  pfc?: string | null;
  merchant?: string;
};

export type FeePerson = {
  name: string;
  why: string;
  // How the lines got here: a statement uploaded (Jane's own category rules) or a linked bank (its
  // category as Plaid gives it, a merchant name on the line).
  source: "uploaded" | "linked";
  data: () => ProfileInput;
  // What the late-fee card must say, or null for no card.
  owed: { cents: number; count: number } | null;
  // What the fee list (every bank fee still owed) must add up to, when the person pins it.
  feeList?: number | null;
};

const CARD_ID = "fx-card";
const CHECKING_ID = "fx-checking";

function build(lines: readonly Line[], source: FeePerson["source"]): () => ProfileInput {
  return () => ({
    ...inputFor("renter"),
    liabilities: [],
    accounts: [
      {
        id: CHECKING_ID,
        name: "Everyday Checking",
        type: "depository",
        subtype: "checking",
        balanceCents: 300_000,
      },
      {
        id: CARD_ID,
        name: "Rewards Card",
        type: "credit",
        subtype: "credit card",
        balanceCents: 0,
      },
    ],
    transactions: lines.map((l) => ({
      date: addDays(SAMPLE_TODAY, -l.daysAgo),
      amountCents: l.cents,
      description: l.description,
      // An uploaded line is categorised by Jane's own rules, as the importer does; a linked bank's fee
      // carries its fee category, and its credit none.
      pfc:
        l.pfc !== undefined
          ? l.pfc
          : source === "uploaded" || l.cents > 0
            ? (categorizeByRules({ description: l.description, amountCents: l.cents, hints: {} })
                ?.detailed ?? null)
            : null,
      accountId: l.on === "checking" ? CHECKING_ID : CARD_ID,
      merchantName: source === "linked" ? (l.merchant ?? null) : null,
    })),
  });
}

const FEE = { description: "LATE PAYMENT FEE", pfc: "BANK_FEES_LATE_FEES" };
export const FEE_REVERSAL_WORDS = [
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
] as const;

const person = (
  name: string,
  why: string,
  source: FeePerson["source"],
  owed: FeePerson["owed"],
  lines: readonly Line[],
  feeList?: number | null,
): FeePerson => ({ name, why, source, owed, data: build(lines, source), feeList });

// One paid $39 fee (30 days ago on the card) and the bank's own words for giving it back 25 days ago.
const refunded = (description: string, source: FeePerson["source"], pfc?: string | null) =>
  person(
    `A late fee and "${description}" (${source})`,
    "the fee and its reversal, same card, five days apart: none paid",
    source,
    null,
    [
      { ...FEE, daysAgo: 30, cents: 3_900, merchant: "Rewards Card" },
      { description, daysAgo: 25, cents: -3_900, ...(pfc !== undefined ? { pfc } : {}) },
    ],
  );

export const FEE_PEOPLE: readonly FeePerson[] = [
  ...(["uploaded", "linked"] as const).flatMap((source) => [
    ...FEE_REVERSAL_WORDS.map((w) =>
      // A linked bank gives its reversal no category of its own: any, here one that is not a fee.
      refunded(w, source, source === "linked" ? "TRANSFER_IN_OTHER_TRANSFER_IN" : undefined),
    ),
    person(
      "Three late fees, one given back whole and $20 of another",
      "$117.00 charged, $39.00 and $20.00 back: $58.00 in 2",
      source,
      { cents: 5_800, count: 2 },
      [
        { ...FEE, daysAgo: 40, cents: 3_900 },
        { ...FEE, daysAgo: 35, cents: 3_900 },
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "LATE FEE REVERSAL", daysAgo: 28, cents: -3_900 },
        { description: "FEE REFUND", daysAgo: 20, cents: -2_000 },
      ],
    ),
    person(
      "An unpaid November fee and a February credit",
      "the credit is from before the fee: it cancels nothing",
      source,
      { cents: 3_900, count: 1 },
      [
        { description: "LATE FEE CREDIT", daysAgo: 290, cents: -3_900 },
        { ...FEE, daysAgo: 30, cents: 3_900 },
      ],
    ),
    person(
      "An unpaid fee and a credit three months after it",
      "a credit past the window is not that fee's refund",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 120, cents: 3_900 },
        { description: "LATE FEE REVERSAL", daysAgo: 30, cents: -3_900 },
      ],
    ),
    person(
      "A late fee on the card and a reversal on the checking account",
      "the credit is on another account: it cancels nothing",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "LATE FEE REVERSAL", daysAgo: 25, cents: -3_900, on: "checking" },
      ],
    ),
    person(
      "A late fee on the card and a late-fee credit on the checking account",
      "the credit is filed as a late fee but is on another account: it cancels nothing",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { ...FEE, description: "LATE FEE CREDIT", daysAgo: 25, cents: -3_900, on: "checking" },
      ],
    ),
    person(
      "An ATM fee refunded, and two late fees",
      "the ATM fee's refund is the ATM fee's: both late fees stay owed",
      source,
      { cents: 7_800, count: 2 },
      [
        { description: "ATM FEE", pfc: "BANK_FEES_ATM_FEES", daysAgo: 40, cents: 3_500 },
        { ...FEE, daysAgo: 38, cents: 3_900 },
        { ...FEE, daysAgo: 36, cents: 3_900 },
        { description: "ATM FEE REFUND", daysAgo: 30, cents: -3_500 },
      ],
    ),
    person(
      "A late fee and a payment processor's fee refund of the same amount",
      "a processor's refund is not the bank's: the late fee stays owed",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "STRIPE PROCESSING FEE REFUND", daysAgo: 25, cents: -3_900 },
      ],
    ),
    ...[
      "TUITION FEE REFUND",
      "APPLICATION FEE REFUND",
      "BOOKING FEE REFUNDED",
      "ENROLLMENT FEE REFUND",
      "DELIVERY SERVICE FEE REFUND",
      "GYM ANNUAL MEMBERSHIP FEE REFUND",
      "FEE REFUND FOR TUITION",
    ].map((w) =>
      person(
        `A late fee and "${w}" on the same card`,
        "a school's, a merchant's or a gym's fee refund is not a bank fee given back",
        source,
        { cents: 3_900, count: 1 },
        [
          { ...FEE, daysAgo: 30, cents: 3_900 },
          { description: w, daysAgo: 25, cents: -3_900 },
        ],
      ),
    ),
    ...[
      ["STANFORD TUITION FEE REFUND", -50_000],
      ["REGISTRATION FEE REFUND", -3_900],
    ].map(([w, c]) =>
      person(
        `A late fee and "${w}" ten days later`,
        "a school's refund leaves the late-fee card as it was",
        source,
        { cents: 3_900, count: 1 },
        [
          { ...FEE, daysAgo: 30, cents: 3_900 },
          { description: w as string, daysAgo: 20, cents: c as number },
        ],
      ),
    ),
    person(
      "A $12 service fee with $10 back, an older late fee open (the credit worded as a fee reversal)",
      "one credit, one fee: it comes off the older fee once, on every card",
      source,
      { cents: 2_900, count: 1 },
      [
        { ...FEE, daysAgo: 40, cents: 3_900 },
        {
          description: "MONTHLY SERVICE FEE",
          daysAgo: 30,
          cents: 1_200,
          pfc: "BANK_FEES_OTHER_BANK_FEES",
        },
        { description: "FEE REVERSAL", daysAgo: 25, cents: -1_000 },
      ],
    ),
    person(
      "A $12 service fee with $10 back worded as a service fee refund, an older late fee open",
      "the fee of the credit's own kind first: the service fee, so the late fee stays $39.00",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 40, cents: 3_900 },
        {
          description: "MONTHLY SERVICE FEE",
          daysAgo: 30,
          cents: 1_200,
          pfc: "BANK_FEES_OTHER_BANK_FEES",
        },
        { description: "MONTHLY SERVICE FEE REFUND", daysAgo: 25, cents: -1_000 },
      ],
    ),
    person(
      "A $95 annual membership fee and its reversal a week later",
      "a card's annual membership fee given back: nothing paid, no card",
      source,
      null,
      [
        { description: "ANNUAL MEMBERSHIP FEE", daysAgo: 20, cents: 9_500 },
        { description: "ANNUAL MEMBERSHIP FEE REVERSAL", daysAgo: 13, cents: -9_500 },
      ],
    ),
    person(
      "Two $12 monthly service fees, each given back as a service fee refund",
      "both fees were given back: no fee paid",
      source,
      null,
      [
        { description: "MONTHLY SERVICE FEE", daysAgo: 60, cents: 1_200 },
        { description: "SERVICE FEE REFUND", daysAgo: 55, cents: -1_200 },
        { description: "MONTHLY SERVICE FEE", daysAgo: 30, cents: 1_200 },
        { description: "SERVICE FEE REFUND", daysAgo: 25, cents: -1_200 },
      ],
    ),
    person(
      "A $39 late fee, a $12 service fee and $10 back as a service fee refund",
      "the $10 comes off the service fee (its own kind): the late fee stays $39.00",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 40, cents: 3_900 },
        { description: "MONTHLY SERVICE FEE", daysAgo: 30, cents: 1_200 },
        { description: "SERVICE FEE REFUND", daysAgo: 25, cents: -1_000 },
      ],
    ),
    ...["INTEREST CHARGE REVERSAL", "FINANCE CHARGE ADJUSTMENT", "INTEREST CHARGE REFUND"].map(
      (w) =>
        person(
          `An unpaid late fee, a $52.10 interest charge and "${w}"`,
          "an interest or finance charge given back cancels no bank fee: the late fee stays $39.00",
          source,
          { cents: 3_900, count: 1 },
          [
            { ...FEE, daysAgo: 40, cents: 3_900 },
            { description: "PURCHASE INTEREST CHARGE", daysAgo: 30, cents: 5_210 },
            { description: w, daysAgo: 25, cents: -5_210 },
          ],
        ),
    ),
    person(
      "A late fee and a courtesy refund of it",
      '"COURTESY REFUND LATE FEE" is the bank giving the late fee back',
      source,
      null,
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "COURTESY REFUND LATE FEE", daysAgo: 25, cents: -3_900 },
      ],
    ),
    person(
      "A late fee and an overdraft reversal of the same amount",
      "a credit for another kind of fee is not this fee's refund",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        {
          description: "OVERDRAFT FEE REVERSAL",
          daysAgo: 25,
          cents: -3_900,
          pfc: "BANK_FEES_OVERDRAFT_FEES",
        },
      ],
    ),
    // Walker 12-01 on 20a850350 (items 2a and 2b), matching fix 3.
    ...[
      "ACH CREDIT SMITH CO CONSULTING FEE",
      "WIRE CREDIT SPEAKING FEE",
      "ACH CREDIT DIRECTOR FEES",
      "MOBILE DEPOSIT CREDIT TUTORING FEE",
      "CONSULTING FEE ADJUSTMENT",
    ].flatMap((w) =>
      [3_900, 40_000].map((cents) =>
        person(
          `A late fee and $${cents / 100} income worded "${w}"`,
          "money earned with 'credit' or 'fee' in its words is no refund, at the fee's size or any other",
          source,
          { cents: 3_900, count: 1 },
          [
            { ...FEE, daysAgo: 30, cents: 3_900 },
            { description: w, daysAgo: 25, cents: -cents },
          ],
        ),
      ),
    ),
    // Other fees given back by a bank whose refund line holds a school, club, ticket or street word.
    ...(
      [
        ["MONTHLY SERVICE FEE", 1_200, "COLLEGE CHECKING MONTHLY FEE REFUND"],
        ["NON-CHASE ATM FEE", 300, "ATM FEE REBATE UNIVERSITY AVE PALO ALTO"],
        ["OVERDRAFT FEE", 3_400, "OVERDRAFT FEE REFUND TICKET 44719"],
        ["OVERDRAFT FEE", 3_400, "REVERSAL OVERDRAFT FEE SCHOOL ST BRANCH"],
        ["ANNUAL FEE", 9_500, "ANNUAL FEE REFUND UNITED CLUB CARD"],
        ["ANNUAL MEMBERSHIP FEE", 9_500, "MEMBERSHIP FEE CREDIT"],
        ["MONTHLY SERVICE FEE", 1_200, "INTEREST CHECKING SERVICE FEE REVERSAL"],
      ] as const
    ).map(([feeText, cents, w]) =>
      person(
        `A $${cents / 100} "${feeText}" and the bank's own "${w}"`,
        "the fee is given back whatever school, club, ticket or street word its refund line holds: no fee paid",
        source,
        null,
        [
          { description: feeText, daysAgo: 30, cents },
          { description: w, daysAgo: 25, cents: -cents },
        ],
      ),
    ),
    // Matching fix 4 (walker 12-02 on 53af98e): who a credit comes from and which kinds it names.
    ...(
      [
        ["MONTHLY SERVICE FEE", 1_200, "DOORDASH SERVICE FEE REFUND"],
        ["OVERDRAFT FEE", 3_400, "DOORDASH SERVICE FEE REFUND"],
        ["MONTHLY SERVICE FEE", 1_200, "UBER SERVICE FEE REFUND"],
        ["OVERDRAFT FEE", 3_400, "AIRBNB SERVICE FEE REFUND"],
        ["MONTHLY SERVICE FEE", 1_200, "INSTACART SERVICE FEE CREDIT"],
        ["OVERDRAFT FEE", 3_400, "SERVICE FEE REFUND"],
        ["ANNUAL FEE", 9_500, "LYFT SERVICE FEE REFUND"],
      ] as const
    ).map(([feeText, cents, w]) =>
      person(
        `A $${cents / 100} "${feeText}" and a $${cents / 100} "${w}"`,
        "a shop's service fee refund, or a service fee refund for another kind of fee, is not this fee given back: it stays owed",
        source,
        null,
        [
          { description: feeText, daysAgo: 30, cents, on: "checking" },
          { description: w, daysAgo: 25, cents: -cents, on: "checking" },
        ],
        cents,
      ),
    ),
    person(
      "A $12 service fee, a shop's $12 service fee refund and the bank's own",
      "the shop's credit is set against no fee; the bank's gives the fee back",
      source,
      null,
      [
        { description: "MONTHLY SERVICE FEE", daysAgo: 30, cents: 1_200, on: "checking" },
        { description: "DOORDASH SERVICE FEE REFUND", daysAgo: 26, cents: -1_200, on: "checking" },
        { description: "SERVICE FEE REFUND", daysAgo: 25, cents: -1_200, on: "checking" },
      ],
      null,
    ),
    ...[
      "LATE FEE AND INTEREST REVERSAL",
      "LATE FEE/INTEREST ADJUSTMENT",
      "LATE FEE & INTEREST REFUND",
    ].map((w) =>
      person(
        `A late fee and "${w}" for the fee and the interest on it`,
        "the line names the late fee as well as the interest: the late fee is given back, no card",
        source,
        null,
        [
          { ...FEE, daysAgo: 40, cents: 3_900 },
          { description: "PURCHASE INTEREST CHARGE", daysAgo: 30, cents: 5_210 },
          { description: w, daysAgo: 25, cents: -3_900 },
        ],
        null,
      ),
    ),
    // Matching fix 5 (walker 12-02 on 3869a69): a bank's own refund, whatever bank, credit union or card product it
    // names, gives its fee back; a shop Jane knows does not.
    ...(
      [
        ["MONTHLY SERVICE FEE", 1_200, "WF SERVICE FEE REFUND"],
        ["MONTHLY SERVICE FEE", 1_200, "PNC SERVICE FEE REFUND"],
        ["MONTHLY SERVICE FEE", 1_200, "VYSTAR CREDIT UNION SERVICE FEE REFUND"],
        ["MONTHLY SERVICE FEE", 1_200, "CUSTOMER SERVICE FEE REFUND"],
        ["MONTHLY SERVICE FEE", 1_200, "ADJ MONTHLY SERVICE FEE"],
        ["ANNUAL FEE", 55_000, "CHASE SAPPHIRE RESERVE ANNUAL FEE REFUND"],
        ["ANNUAL FEE", 9_500, "FREEDOM UNLIMITED ANNUAL FEE REFUND"],
        ["STATEMENT FEE", 300, "ELECTRONIC STATEMENT FEE REFUND"],
      ] as const
    ).map(([feeText, cents, w]) =>
      person(
        `A $${cents / 100} "${feeText}" and the bank's own "${w}"`,
        "no shop Jane knows is named: the refund is the bank's and gives the fee back",
        source,
        null,
        [
          { description: feeText, daysAgo: 30, cents, on: "checking" },
          { description: w, daysAgo: 25, cents: -cents, on: "checking" },
        ],
        null,
      ),
    ),
    ...[
      "UBER SERVICE FEE REFUND",
      "TICKETMASTER SERVICE FEE REFUND",
      "COMCAST SERVICE FEE REFUND",
    ].map((w) =>
      person(
        `A $12 "MONTHLY SERVICE FEE" and a $12 "${w}"`,
        "a shop Jane's category rules know is a third party: the fee stays owed",
        source,
        null,
        [
          { description: "MONTHLY SERVICE FEE", daysAgo: 30, cents: 1_200, on: "checking" },
          { description: w, daysAgo: 25, cents: -1_200, on: "checking" },
        ],
        1_200,
      ),
    ),
    ...["INTEREST AND LATE FEE REVERSAL", "INTEREST & LATE FEE REFUND"].map((w) =>
      person(
        `A late fee and "${w}"`,
        "a line that names the fee and the interest gives the fee back",
        source,
        null,
        [
          { ...FEE, daysAgo: 40, cents: 3_900 },
          { description: w, daysAgo: 25, cents: -3_900 },
        ],
        null,
      ),
    ),
    // The walker's on-screen people (d3vfwf, d3vfcust): two $12 service fees, each refunded four days later.
    ...["WF MONTHLY SERVICE FEE REFUND", "CUSTOMER SERVICE FEE REFUND"].map((w) =>
      person(
        `Two $12 monthly service fees, each refunded four days later by "${w}"`,
        "no fee paid: no fee card and no bank fees on the fee list",
        source,
        null,
        [
          { description: "MONTHLY SERVICE FEE", daysAgo: 60, cents: 1_200, on: "checking" },
          { description: w, daysAgo: 56, cents: -1_200, on: "checking" },
          { description: "MONTHLY SERVICE FEE", daysAgo: 29, cents: 1_200, on: "checking" },
          { description: w, daysAgo: 25, cents: -1_200, on: "checking" },
        ],
        null,
      ),
    ),
    person(
      'A late fee and "INTEREST ON LATE FEE REFUND"',
      "interest named first refunds the interest alone: the late fee stays",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 40, cents: 3_900 },
        { description: "INTEREST ON LATE FEE REFUND", daysAgo: 25, cents: -3_900 },
      ],
    ),
    person(
      "Two $34 overdraft fees and two $400 consulting-fee deposits",
      "income worded 'credit ... fee' cancels no overdraft fee: both stay paid",
      source,
      null,
      [
        { description: "OVERDRAFT FEE", daysAgo: 40, cents: 3_400 },
        { description: "OVERDRAFT FEE", daysAgo: 30, cents: 3_400 },
        { description: "ACH CREDIT SMITH CO CONSULTING FEE", daysAgo: 38, cents: -40_000 },
        { description: "ACH CREDIT SMITH CO CONSULTING FEE", daysAgo: 28, cents: -40_000 },
      ],
    ),
    person(
      "One $78 credit for two $39 late fees",
      "one line gives several fees back: at most their sum, both cancel",
      source,
      null,
      [
        { ...FEE, daysAgo: 40, cents: 3_900 },
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "LATE FEE REFUND", daysAgo: 25, cents: -7_800 },
      ],
    ),
    person(
      "A $39 late fee and a $78 late fee refund",
      "it names the late fee and is no more than 3 x it: the other $39 was before the data, the fee is given back",
      source,
      null,
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "LATE FEE REFUND", daysAgo: 25, cents: -7_800 },
      ],
    ),
    person(
      "A $39 late fee and a $2,500 late fee refund",
      "far more than any late fee in the data: not a fee refund, the fee stays owed",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "LATE FEE REFUND", daysAgo: 25, cents: -250_000 },
      ],
    ),
    person(
      "A $39 late fee and a $2,500 'ACH CREDIT LATE FEE SETTLEMENT'",
      "income that says late fee: no word for giving back, the fee stays owed",
      source,
      { cents: 3_900, count: 1 },
      [
        { ...FEE, daysAgo: 30, cents: 3_900 },
        { description: "ACH CREDIT LATE FEE SETTLEMENT", daysAgo: 25, cents: -250_000 },
      ],
    ),
    ...[
      "LATE FEE REVERSAL - DELIVERY OF STATEMENT",
      "LATE FEE REFUND UNIVERSITY AVE BRANCH",
      "CHASE UNIVERSITY CARD LATE FEE REFUND",
      "LATE FEE WAIVED CLUB ST",
    ].map((w) =>
      person(
        `A late fee and the bank's own "${w}"`,
        "a school, club or delivery word in an account, street or card name does not undo the bank's refund",
        source,
        null,
        [
          { ...FEE, daysAgo: 30, cents: 3_900 },
          { description: w, daysAgo: 25, cents: -3_900 },
        ],
      ),
    ),
  ]),
];

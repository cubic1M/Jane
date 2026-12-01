import type { FindingType } from "@/generated/prisma/client";
import {
  AS_OF,
  CARD,
  CHECKING,
  GEICO,
  GROCERIES,
  HULU,
  NETFLIX,
  SAVINGS,
  SPOTIFY,
  input,
  monthly,
  plaidStream,
  monthsAgo,
  tx,
} from "@/detection/__fixtures__/build";
import type { DetectionInput, DetectionTransaction } from "@/detection/types";
import { addDays } from "@/detection/units";

// Gate 1 (findings gates): the trap people for every Finding card type. For each type, at least
// two made-up people it MUST fire for and at least three near-misses it MUST stay silent for. A
// new FindingType does not compile without an entry here, and src/traps/traps.test.ts fails for an
// entry with fewer than two or three. The people are built with the fixtures the detection tests
// already use (src/detection/__fixtures__/build.ts); nothing here is real data.

export type Trap = {
  name: string;
  // Two streams share this person's card key: taking one stream's evidence leaves the other's card, so
  // the evidence test takes all of it (its transactions and its bank streams).
  sharesKey?: true;
  // What makes this person a case for or against the card, in plain words.
  why: string;
  data: DetectionInput;
};

export type TrapSet = { fires: readonly Trap[]; silent: readonly Trap[] };

const trap = (name: string, why: string, data: DetectionInput, sharesKey?: true): Trap => ({
  name,
  why,
  data,
  ...(sharesKey ? { sharesKey } : {}),
});

// A charge `daysAgo` days before the fixtures' today.
const at = (
  daysAgo: number,
  amountCents: number,
  over: Partial<DetectionTransaction> = {},
): DetectionTransaction =>
  tx({ date: addDays(AS_OF, -daysAgo), amountCents, accountId: CARD.id, ...over });

const COFFEE = {
  description: "STARBUCKS STORE 12044",
  merchantName: "Starbucks",
  pfcPrimary: "FOOD_AND_DRINK",
  pfcDetailed: "FOOD_AND_DRINK_COFFEE",
};
const MASTERCLASS = {
  description: "MASTERCLASS.COM",
  merchantName: "MasterClass",
  pfcPrimary: "GENERAL_SERVICES",
  pfcDetailed: "GENERAL_SERVICES_EDUCATION",
};
const GYM = {
  description: "PLANET FITNESS",
  merchantName: "Planet Fitness",
  pfcPrimary: "PERSONAL_CARE",
  pfcDetailed: "PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS",
};
const PHONE = {
  description: "VERIZON WIRELESS",
  merchantName: "Verizon Wireless",
  pfcPrimary: "RENT_AND_UTILITIES",
  pfcDetailed: "RENT_AND_UTILITIES_TELEPHONE",
};
const POWER = {
  description: "PG AND E",
  merchantName: "PG&E",
  pfcPrimary: "RENT_AND_UTILITIES",
  pfcDetailed: "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY",
};
const PANDORA = {
  description: "PANDORA MEDIA",
  merchantName: "Pandora",
  pfcPrimary: "ENTERTAINMENT",
  pfcDetailed: "ENTERTAINMENT_MUSIC_AND_AUDIO",
};
const ASURION = {
  description: "ASURION WIRELESS PROTECTION",
  merchantName: "Asurion",
  pfcPrimary: "GENERAL_SERVICES",
  pfcDetailed: "GENERAL_SERVICES_INSURANCE",
};
const fee = (daysAgo: number, cents: number, detailed: string, accountId = CHECKING.id) =>
  at(daysAgo, cents, {
    accountId,
    description: detailed,
    pfcPrimary: "BANK_FEES",
    pfcDetailed: detailed,
  });
const oldHistory = (accountId: string) =>
  at(380, 2_000, { accountId, description: "TARGET", pfcPrimary: "GENERAL_MERCHANDISE" });
const onCard = (over: Partial<DetectionTransaction>) => ({ accountId: CARD.id, ...over });
const refund = (daysAgo: number, cents: number, over: Partial<DetectionTransaction>) =>
  at(daysAgo, -cents, over);

// Two bank streams at one merchant at two prices (held-deploy 6a3d7e2: Spotify $16.99 and $5.99): they
// share one key on the Subscriptions page, and each keeps its card.
const bankStream = (n: string, account: string, merchant: string, pfc: string, cents: number) =>
  plaidStream({
    id: `row${n}`,
    plaidStreamId: `plaid${n}`,
    accountId: account,
    merchantName: merchant,
    lastAmountCents: cents,
    averageAmountCents: cents,
    pfcDetailed: pfc,
    transactionIds: [`${n}a`, `${n}b`, `${n}c`],
  });
const planCharges = (n: string, account: string, merchant: string, pfc: string, cents: number) =>
  ["a", "b", "c", "d"].map((letter, i) =>
    tx({
      id: `${n}${letter}`,
      plaidTransactionId: `${n}${letter}`,
      accountId: account,
      date: addDays(AS_OF, -(3 - i) * 30),
      amountCents: cents,
      description: merchant.toUpperCase(),
      merchantName: merchant,
      pfcPrimary: pfc.startsWith("ENTERTAINMENT")
        ? "ENTERTAINMENT"
        : pfc.startsWith("RENT_AND_UTILITIES")
          ? "RENT_AND_UTILITIES"
          : "GENERAL_SERVICES",
      pfcDetailed: pfc,
    }),
  );
const twoPlans = (merchant: string, pfc: string, dear: number, cheap: number) =>
  input({
    transactions: [
      ...planCharges("1", CARD.id, merchant, pfc, dear),
      ...planCharges("2", CHECKING.id, merchant, pfc, cheap),
    ],
    recurringStreams: [
      {
        ...bankStream("1", CARD.id, merchant, pfc, dear),
        transactionIds: ["1a", "1b", "1c", "1d"],
      },
      {
        ...bankStream("2", CHECKING.id, merchant, pfc, cheap),
        transactionIds: ["2a", "2b", "2c", "2d"],
      },
    ],
  });
// The dearer plan's own charges: four at the old price, the newest higher.
const risingPlan = (merchant: string, pfc: string, old: number, now: number) =>
  input({
    transactions: ["1a", "1b", "1c", "1d", "1e"].map((id, i) =>
      tx({
        id,
        plaidTransactionId: id,
        accountId: CARD.id,
        date: addDays(AS_OF, -(4 - i) * 30),
        amountCents: i === 4 ? now : old,
        description: merchant.toUpperCase(),
        merchantName: merchant,
        pfcPrimary: pfc.split("_")[0] === "ENTERTAINMENT" ? "ENTERTAINMENT" : "GENERAL_SERVICES",
        pfcDetailed: pfc,
      }),
    ),
    recurringStreams: [
      {
        ...bankStream("1", CARD.id, merchant, pfc, now),
        transactionIds: ["1a", "1b", "1c", "1d", "1e"],
      },
      bankStream("2", CHECKING.id, merchant, pfc, 299),
    ],
  });

const geicoBills = [3, 2, 1, 0].map((m) =>
  tx({ ...GEICO, date: monthsAgo(m, 1), amountCents: 9_800 }),
);

export const FINDING_TRAPS: Record<FindingType, TrapSet> = {
  subscription_review: {
    fires: [
      trap(
        "Spotify at $16.99 and $5.99",
        "two streams at one merchant, one key: both keep their review card",
        twoPlans("Spotify", "ENTERTAINMENT_MUSIC_AND_AUDIO", 1_699, 599),
        true,
      ),
      trap(
        "Netflix every month",
        "five months of one streaming price",
        input({ transactions: monthly(5, 1_549, onCard(NETFLIX)) }),
      ),
      trap(
        "A gym every month",
        "six months of a gym fee, a plan by its category",
        input({ transactions: monthly(6, 4_500, onCard(GYM)) }),
      ),
    ],
    silent: [
      trap(
        "Two coffees a year apart",
        "founder case 1: two Starbucks purchases, not a subscription",
        input({ transactions: [at(10, 565, COFFEE), at(300, 1_130, COFFEE)] }),
      ),
      trap(
        "One Netflix charge",
        "a single charge is not a plan yet",
        input({ transactions: [at(5, 1_549, NETFLIX)] }),
      ),
      trap(
        "Weekly groceries at uneven amounts",
        "an everyday shop, never the same price twice",
        input({
          transactions: [4_210, 6_845, 3_120, 9_015, 5_560, 7_230, 2_890, 6_100].map((c, i) =>
            at(i * 7 + 2, c, onCard(GROCERIES)),
          ),
        }),
      ),
    ],
  },
  duplicate_subscription: {
    fires: [
      trap(
        "Netflix and Hulu",
        "two video services every month",
        input({
          transactions: [...monthly(4, 1_549, onCard(NETFLIX)), ...monthly(4, 1_799, onCard(HULU))],
        }),
      ),
      trap(
        "Spotify and Pandora",
        "two music services every month",
        input({
          transactions: [
            ...monthly(4, 1_199, onCard(SPOTIFY)),
            ...monthly(4, 499, onCard(PANDORA)),
          ],
        }),
      ),
    ],
    silent: [
      trap(
        "Netflix only",
        "one service of its kind",
        input({ transactions: monthly(4, 1_549, onCard(NETFLIX)) }),
      ),
      trap(
        "Netflix and Spotify",
        "two services of different kinds",
        input({
          transactions: [
            ...monthly(4, 1_549, onCard(NETFLIX)),
            ...monthly(4, 1_199, onCard(SPOTIFY)),
          ],
        }),
      ),
      trap(
        "Netflix on two cards",
        "one merchant billed twice is not two services",
        input({
          transactions: [
            ...monthly(4, 1_549, onCard(NETFLIX)),
            ...monthly(4, 1_549, { ...NETFLIX, accountId: CHECKING.id }),
          ],
        }),
      ),
      trap(
        "Netflix and one Hulu purchase",
        "a single Hulu charge is not a second plan",
        input({
          transactions: [...monthly(4, 1_549, onCard(NETFLIX)), at(3, 1_799, HULU)],
        }),
      ),
    ],
  },
  price_increase: {
    fires: [
      trap(
        "Apple goes up on the dearer of two plans",
        "the rise is on the $10.99 plan, beside a $2.99 one at the same merchant",
        risingPlan("Apple", "ENTERTAINMENT_TV_AND_MOVIES", 1_099, 1_399),
      ),
      trap(
        "Netflix goes up",
        "four steady months, then a higher price",
        input({ transactions: monthly(5, [1_549, 1_549, 1_549, 1_549, 1_999], onCard(NETFLIX)) }),
      ),
      trap(
        "Spotify goes up",
        "five steady months, then a higher price",
        input({
          transactions: monthly(6, [1_099, 1_099, 1_099, 1_099, 1_099, 1_299], onCard(SPOTIFY)),
        }),
      ),
    ],
    silent: [
      trap(
        "Netflix at one price",
        "nothing changed",
        input({ transactions: monthly(5, 1_549, onCard(NETFLIX)) }),
      ),
      trap(
        "A power bill that moves every month",
        "a bill that follows use is not a price rise",
        input({
          transactions: monthly(5, [8_200, 6_100, 9_900, 7_400, 11_800], onCard(POWER)),
        }),
      ),
      trap(
        "One Netflix charge, then a higher one",
        "one earlier charge is not a steady price",
        input({ transactions: monthly(2, [1_549, 1_999], onCard(NETFLIX)) }),
      ),
      trap(
        "Eleven cents more",
        "a rise under the threshold",
        input({ transactions: monthly(5, [1_549, 1_549, 1_549, 1_549, 1_560], onCard(NETFLIX)) }),
      ),
    ],
  },
  trial_conversion: {
    fires: [
      trap(
        "A $1 trial, then Streamflix at full price",
        "a small first charge, then a full one two weeks later",
        input({
          transactions: [
            at(20, 100, {
              ...NETFLIX,
              description: "STREAMFLIX TRIAL",
              merchantName: "Streamflix",
            }),
            at(6, 1_299, { ...NETFLIX, description: "STREAMFLIX", merchantName: "Streamflix" }),
          ],
        }),
      ),
      trap(
        "MasterClass, $1 then $120",
        "founder case 2: the card stays and the Subscriptions page lists the trial (its trials section)",
        input({ transactions: [at(25, 100, MASTERCLASS), at(11, 12_000, MASTERCLASS)] }),
      ),
      trap(
        "A $1 trial, then Hulu, with the second charge repeating",
        "the trial turns into a plan that charges again",
        input({
          transactions: [at(50, 100, HULU), at(36, 1_799, HULU), at(6, 1_799, HULU)],
        }),
      ),
    ],
    silent: [
      trap(
        "Two coffees a year apart",
        "founder case 1: a small purchase and a larger one a year later",
        input({ transactions: [at(30, 100, COFFEE), at(10, 1_130, COFFEE)] }),
      ),
      trap(
        "A fuel pump hold",
        "a $1 hold and the fill-up the same day",
        input({
          transactions: [
            at(10, 100, {
              description: "SHELL OIL",
              merchantName: "Shell",
              pfcPrimary: "TRANSPORTATION",
              pfcDetailed: "TRANSPORTATION_GAS",
            }),
            at(10, 4_500, {
              description: "SHELL OIL",
              merchantName: "Shell",
              pfcPrimary: "TRANSPORTATION",
              pfcDetailed: "TRANSPORTATION_GAS",
            }),
          ],
        }),
      ),
      trap(
        "Netflix at one price",
        "the first charge was already full price",
        input({ transactions: monthly(4, 1_549, onCard(NETFLIX)) }),
      ),
    ],
  },
  charge_after_cancel: {
    fires: [
      trap(
        "Netflix charged after Jane cancelled it",
        "a monthly price came again a month after the cancel",
        input({
          transactions: [...monthly(3, 1_549, onCard(NETFLIX)), at(1, 1_549, NETFLIX)],
          cancelledMerchants: [{ merchantKey: "netflix", cancelledOn: addDays(AS_OF, -40) }],
        }),
      ),
      trap(
        "Hulu charged after Jane cancelled it",
        "two charges after the cancel, at the plan's price",
        input({
          transactions: [
            ...monthly(4, 1_799, onCard(HULU)),
            at(2, 1_799, HULU),
            at(32, 1_799, HULU),
          ],
          cancelledMerchants: [{ merchantKey: "hulu", cancelledOn: addDays(AS_OF, -50) }],
        }),
      ),
    ],
    silent: [
      trap(
        "Nothing cancelled",
        "a monthly plan Jane never cancelled",
        input({ transactions: monthly(4, 1_549, onCard(NETFLIX)) }),
      ),
      trap(
        "Cancelled, no charge since",
        "the charges stopped when it was cancelled",
        input({
          transactions: monthly(3, 1_549, onCard(NETFLIX)).map((t) => ({
            ...t,
            date: addDays(t.date, -90),
          })),
          cancelledMerchants: [{ merchantKey: "netflix", cancelledOn: addDays(AS_OF, -40) }],
        }),
      ),
      trap(
        "A charge inside the grace days",
        "a charge already on its way when the cancel happened",
        input({
          transactions: [at(100, 1_549, NETFLIX), at(70, 1_549, NETFLIX), at(38, 1_549, NETFLIX)],
          cancelledMerchants: [{ merchantKey: "netflix", cancelledOn: addDays(AS_OF, -40) }],
        }),
      ),
      trap(
        "A one-time purchase after the cancel",
        "a purchase nothing like the plan's price",
        input({
          transactions: [
            ...[120, 90, 60].map((d) => at(d, 1_549, NETFLIX)),
            at(5, 9_900, { ...NETFLIX, description: "NETFLIX SHOP GIFT" }),
          ],
          cancelledMerchants: [{ merchantKey: "netflix", cancelledOn: addDays(AS_OF, -40) }],
        }),
      ),
    ],
  },
  duplicate_charge: {
    fires: [
      trap(
        "Charged twice at a shop",
        "the same amount at the same merchant on two days in a row",
        input({
          transactions: [
            at(4, 8_999, {
              description: "BEST BUY 0044",
              merchantName: "Best Buy",
              pfcPrimary: "GENERAL_MERCHANDISE",
            }),
            at(3, 8_999, {
              description: "BEST BUY 0044",
              merchantName: "Best Buy",
              pfcPrimary: "GENERAL_MERCHANDISE",
            }),
          ],
        }),
      ),
      trap(
        "Charged twice for a repair",
        "the same amount on the same day, no refund",
        input({
          transactions: [
            at(6, 32_000, {
              description: "ACME PLUMBING",
              merchantName: "Acme Plumbing",
              pfcPrimary: "GENERAL_SERVICES",
            }),
            at(6, 32_000, {
              description: "ACME PLUMBING",
              merchantName: "Acme Plumbing",
              pfcPrimary: "GENERAL_SERVICES",
            }),
          ],
        }),
      ),
    ],
    silent: [
      trap(
        "The same amount a month apart",
        "a monthly charge, not a double charge",
        input({
          transactions: monthly(
            2,
            8_999,
            onCard({ description: "BEST BUY 0044", merchantName: "Best Buy" }),
          ),
        }),
      ),
      trap(
        "Two different amounts",
        "same shop, different totals",
        input({
          transactions: [
            at(5, 8_999, { description: "BEST BUY 0044", merchantName: "Best Buy" }),
            at(3, 4_500, { description: "BEST BUY 0044", merchantName: "Best Buy" }),
          ],
        }),
      ),
      trap(
        "Twice, then refunded",
        "the merchant already gave one back",
        input({
          transactions: [
            at(8, 8_999, { description: "BEST BUY 0044", merchantName: "Best Buy" }),
            at(7, 8_999, { description: "BEST BUY 0044", merchantName: "Best Buy" }),
            refund(5, 8_999, { description: "BEST BUY 0044", merchantName: "Best Buy" }),
          ],
        }),
      ),
      trap(
        "Two small coffees",
        "an everyday purchase under the minimum",
        input({ transactions: [at(3, 575, COFFEE), at(2, 575, COFFEE)] }),
      ),
    ],
  },
  bank_fees: {
    fires: [
      trap(
        "Overdraft fees",
        "two overdraft fees on checking",
        input({
          transactions: [
            fee(40, 3_400, "BANK_FEES_OVERDRAFT_FEES"),
            fee(10, 3_400, "BANK_FEES_OVERDRAFT_FEES"),
            oldHistory(CHECKING.id),
          ],
        }),
      ),
      trap(
        "A monthly maintenance fee",
        "a $12 fee every month",
        input({
          transactions: [
            ...monthly(5, 1_200, {
              accountId: CHECKING.id,
              description: "MONTHLY MAINTENANCE FEE",
              pfcPrimary: "BANK_FEES",
              pfcDetailed: "BANK_FEES_OTHER_BANK_FEES",
            }),
            oldHistory(CHECKING.id),
          ],
        }),
      ),
    ],
    silent: [
      trap(
        "No fees at all",
        "groceries only",
        input({ transactions: monthly(4, 5_000, onCard(GROCERIES)) }),
      ),
      trap(
        "A refund of a fee",
        "a fee that came back is not a fee paid",
        input({
          transactions: [
            fee(30, 3_400, "BANK_FEES_OVERDRAFT_FEES"),
            at(28, -3_400, {
              accountId: CHECKING.id,
              description: "FEE REFUND",
              pfcPrimary: "BANK_FEES",
              pfcDetailed: "BANK_FEES_OVERDRAFT_FEES",
            }),
            oldHistory(CHECKING.id),
          ],
        }),
      ),
      trap(
        "Interest on a card is not a bank fee",
        "card interest has its own card",
        input({ transactions: [fee(20, 2_500, "BANK_FEES_INTEREST_CHARGE", CARD.id)] }),
      ),
    ],
  },
  card_interest: {
    fires: [
      trap(
        "Three months of interest",
        "interest charged on the card every month",
        input({
          transactions: [
            oldHistory(CARD.id),
            fee(80, 4_100, "BANK_FEES_INTEREST_CHARGE", CARD.id),
            fee(50, 4_300, "BANK_FEES_INTEREST_CHARGE", CARD.id),
            fee(20, 4_500, "BANK_FEES_INTEREST_CHARGE", CARD.id),
          ],
        }),
      ),
      trap(
        "One big interest charge",
        "a single month of interest on a card",
        input({
          transactions: [
            oldHistory(CARD.id),
            fee(25, 18_900, "BANK_FEES_INTEREST_CHARGE", CARD.id),
          ],
        }),
      ),
    ],
    silent: [
      trap(
        "A card paid in full",
        "purchases and no interest",
        input({ transactions: monthly(4, 5_000, onCard(GROCERIES)) }),
      ),
      trap(
        "An overdraft fee on checking",
        "a fee, not interest",
        input({ transactions: [fee(20, 3_400, "BANK_FEES_OVERDRAFT_FEES")] }),
      ),
      trap(
        "Interest paid on a savings account",
        "money in, and on a depository account",
        input({
          transactions: [
            at(20, -900, {
              accountId: SAVINGS.id,
              description: "INTEREST PAID",
              pfcPrimary: "INCOME",
              pfcDetailed: "INCOME_INTEREST_EARNED",
            }),
          ],
        }),
      ),
    ],
  },
  idle_cash: {
    fires: [
      trap(
        "$17,500 in cash on $2,000 a month",
        "far more than three months of spending, no card interest",
        input({ transactions: monthly(7, 200_000, onCard(GROCERIES)) }),
      ),
      trap(
        "Savings of $40,000 on $1,500 a month",
        "a long history and a big cushion left over",
        input({
          accounts: [CHECKING, { ...SAVINGS, currentBalanceCents: 4_000_000 }, CARD],
          transactions: monthly(9, 150_000, onCard(GROCERIES)),
        }),
      ),
    ],
    silent: [
      trap(
        "Cash about three months of spending",
        "balances that match the cushion",
        input({
          accounts: [
            { ...CHECKING, currentBalanceCents: 600_000 },
            { ...SAVINGS, currentBalanceCents: 0 },
            CARD,
          ],
          transactions: monthly(7, 200_000, onCard(GROCERIES)),
        }),
      ),
      trap(
        "No history",
        "a balance and nothing to measure spending against",
        input({ transactions: [] }),
      ),
      trap(
        "A paycheck that just stopped",
        "none of the cash is extra just after pay ended",
        input({
          transactions: [
            ...monthly(7, 200_000, onCard(GROCERIES)),
            ...[3, 4, 5, 6, 7, 8].map((i) =>
              tx({
                date: monthsAgo(i, 5),
                amountCents: -300_000,
                description: "NORTHWIND PAYROLL",
                pfcPrimary: "INCOME",
                pfcDetailed: "INCOME_SALARY",
              }),
            ),
          ],
        }),
      ),
    ],
  },
  low_balance_risk: {
    fires: [
      trap(
        "$50 in checking before the insurance bill",
        "a monthly bill larger than the balance",
        input({
          accounts: [{ ...CHECKING, currentBalanceCents: 5_000 }],
          transactions: geicoBills,
        }),
      ),
      trap(
        "$90 in checking before the insurance bill",
        "a bill that takes the account under the cushion",
        input({
          accounts: [{ ...CHECKING, currentBalanceCents: 9_000 }],
          transactions: geicoBills,
        }),
      ),
    ],
    silent: [
      trap(
        "$5,000 in checking",
        "plenty for the bill",
        input({
          accounts: [{ ...CHECKING, currentBalanceCents: 500_000 }],
          transactions: geicoBills,
        }),
      ),
      trap(
        "A comfortable balance, no bills",
        "nothing is due and the balance is above the cushion",
        input({ accounts: [{ ...CHECKING, currentBalanceCents: 300_000 }], transactions: [] }),
      ),
      trap(
        "A balance from an old statement",
        "too old to walk forward",
        input({
          accounts: [{ ...CHECKING, currentBalanceCents: 5_000, balanceAsOf: addDays(AS_OF, -90) }],
          transactions: geicoBills.map((t) => ({ ...t, date: addDays(t.date, -90) })),
        }),
      ),
    ],
  },
  insurance_reshop: {
    fires: [
      trap(
        "Two State Farm policies",
        "two premiums at one insurer, different prices",
        twoPlans("State Farm", "GENERAL_SERVICES_INSURANCE", 14_000, 4_500),
        true,
      ),
      trap(
        "Geico every month",
        "a recurring car insurance premium",
        input({ transactions: monthly(5, 9_800, onCard(GEICO)) }),
      ),
      trap(
        "State Farm every month",
        "a recurring premium under a bank's raw line",
        input({
          transactions: monthly(5, 14_000, {
            accountId: CARD.id,
            description: "STATE FARM RO 27 DES:CPC-CLIENT",
            merchantName: "State Farm",
            pfcPrimary: "GENERAL_SERVICES",
            pfcDetailed: "GENERAL_SERVICES_INSURANCE",
          }),
        }),
      ),
    ],
    silent: [
      trap(
        "One premium",
        "a single payment is not a recurring policy",
        input({ transactions: [at(10, 9_800, GEICO)] }),
      ),
      trap(
        "Netflix every month",
        "not insurance",
        input({ transactions: monthly(5, 1_549, onCard(NETFLIX)) }),
      ),
      trap(
        "Medicare",
        "a government cover has no one to shop it to",
        input({
          transactions: monthly(5, 17_400, {
            accountId: CARD.id,
            description: "MEDICARE PREMIUM",
            merchantName: "Medicare",
            pfcPrimary: "GENERAL_SERVICES",
            pfcDetailed: "GENERAL_SERVICES_INSURANCE",
          }),
        }),
      ),
    ],
  },
  bill_negotiation: {
    fires: [
      trap(
        "Two Verizon lines",
        "two phone bills at one carrier, both above the typical price",
        twoPlans("Verizon Wireless", "RENT_AND_UTILITIES_TELEPHONE", 18_000, 11_500),
        true,
      ),
      trap(
        "A $180 phone bill",
        "well above the typical phone range",
        input({ transactions: monthly(5, 18_000, onCard(PHONE)) }),
      ),
      trap(
        "A $240 phone bill",
        "far above the typical range",
        input({ transactions: monthly(5, 24_000, onCard(PHONE)) }),
      ),
    ],
    silent: [
      trap(
        "A $45 phone bill",
        "inside the typical range",
        input({ transactions: monthly(5, 4_500, onCard(PHONE)) }),
      ),
      trap(
        "A power bill",
        "not a bill with a benchmark",
        input({ transactions: monthly(5, 18_000, onCard(POWER)) }),
      ),
      trap(
        "One phone payment",
        "a single charge is not a bill yet",
        input({ transactions: [at(5, 18_000, PHONE)] }),
      ),
    ],
  },
  covered_by_card: {
    fires: [
      trap(
        "Phone protection, bill on the card",
        "a phone plan the card already gives",
        input({
          transactions: [
            ...monthly(4, 14_500, onCard(PHONE)),
            ...monthly(4, 1_700, onCard(ASURION)),
          ],
          cardProducts: { [CARD.id]: "demo-card" },
        }),
      ),
      trap(
        "Phone protection, other price",
        "the same cover at another price",
        input({
          transactions: [
            ...monthly(5, 9_500, onCard(PHONE)),
            ...monthly(5, 1_199, onCard(ASURION)),
          ],
          cardProducts: { [CARD.id]: "demo-card" },
        }),
      ),
    ],
    silent: [
      trap(
        "No card on file",
        "the plan, but no card the catalog knows",
        input({
          transactions: [
            ...monthly(4, 14_500, onCard(PHONE)),
            ...monthly(4, 1_700, onCard(ASURION)),
          ],
        }),
      ),
      trap(
        "Phone bill paid from checking",
        "the card's condition is not met",
        input({
          transactions: [
            ...monthly(4, 14_500, { ...PHONE, accountId: CHECKING.id }),
            ...monthly(4, 1_700, onCard(ASURION)),
          ],
          cardProducts: { [CARD.id]: "demo-card" },
        }),
      ),
      trap(
        "A card but no plan",
        "nothing the card duplicates",
        input({
          transactions: monthly(4, 14_500, onCard(PHONE)),
          cardProducts: { [CARD.id]: "demo-card" },
        }),
      ),
    ],
  },
};

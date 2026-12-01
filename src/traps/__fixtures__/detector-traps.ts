import { PERSON_IDS, type PersonId } from "@/config/people";
import { addDays } from "@/detection/units";
import type { ProfileInput } from "@/profile/build";
import { SAMPLE_TODAY, inputFor } from "@/profile/sample";
import { SAMPLE_REACH } from "./sample-reach";

// Gate 1 (findings gates) for the suggestion detectors (src/detectors): the people each one MUST
// fire for and the ones it MUST stay silent for. The people are the eight sample people (the same
// ones the detector harness and the sweeps use, src/profile/sample.ts) and, where they cannot
// settle it, made-up people built from them with their charges replaced (`made`). A detector is
// trapped when it has at least two firing and three silent people; the ones that do not yet are on
// NO_TRAPS_YET (src/traps/__fixtures__/no-traps-yet.ts).

export type DetectorPerson = { name: string; why: string; data: () => ProfileInput };
export type DetectorTrapSet = {
  fires: readonly DetectorPerson[];
  silent: readonly DetectorPerson[];
};

const sample = (id: PersonId): DetectorPerson => ({
  name: `sample person ${id}`,
  why: "one of the eight sample people (src/config/people.ts)",
  data: () => inputFor(id),
});

type Row = {
  daysAgo: number;
  cents: number;
  description: string;
  merchant?: string;
  pfc?: string | null;
  // Which of the person's own accounts it is on, when `book` gives them one of each.
  on?: "checking" | "card";
};

// Accounts of their own, so a card's balance reads as theirs: one checking account with this much
// in it, one credit card owing this much.
type Book = { checkingCents: number; cardOwedCents?: number };

// A person with the renter's accounts and facts and only the charges given: what the transaction
// readers see. Nothing else of the renter's changes, so no other card's cause is added.
function made(name: string, why: string, rows: readonly Row[], book?: Book): DetectorPerson {
  return {
    name,
    why,
    data: () => {
      const base = inputFor("renter");
      const own = book
        ? [
            {
              id: "made-checking",
              name: "Everyday Checking",
              type: "depository",
              subtype: "checking",
              balanceCents: book.checkingCents,
            },
            {
              id: "made-card",
              name: "Rewards Card",
              type: "credit",
              subtype: "credit card",
              balanceCents: book.cardOwedCents ?? 0,
            },
          ]
        : null;
      const accountId =
        base.accounts.find((a) => a.type === "credit")?.id ?? base.accounts[0]?.id ?? "acct";
      return {
        ...base,
        liabilities: [],
        ...(own ? { accounts: own } : {}),
        transactions: rows.map((r) => ({
          date: addDays(SAMPLE_TODAY, -r.daysAgo),
          amountCents: r.cents,
          description: r.description,
          pfc: r.pfc ?? null,
          accountId: own ? (r.on === "checking" ? "made-checking" : "made-card") : accountId,
          merchantName: r.merchant ?? null,
        })),
      };
    },
  };
}

const NETFLIX = {
  description: "NETFLIX.COM",
  merchant: "Netflix",
  pfc: "ENTERTAINMENT_TV_AND_MOVIES",
};
const CHATGPT = {
  description: "CHATGPT SUBSCRIPTION",
  merchant: "ChatGPT",
  pfc: "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
};
const OPENAI = {
  description: "OPENAI *CHATGPT SUBSCR",
  merchant: "OpenAI",
  pfc: "GENERAL_SERVICES_OTHER_GENERAL_SERVICES",
};
const HULU = {
  description: "HULU 877-8244858",
  merchant: "Hulu",
  pfc: "ENTERTAINMENT_TV_AND_MOVIES",
};
const COFFEE = {
  description: "STARBUCKS STORE 12044",
  merchant: "Starbucks",
  pfc: "FOOD_AND_DRINK_COFFEE",
};
const MASTERCLASS = {
  description: "MASTERCLASS.COM",
  merchant: "MasterClass",
  pfc: "GENERAL_SERVICES_EDUCATION",
};
const POWER = {
  description: "PG AND E",
  merchant: "PG&E",
  pfc: "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY",
};
const SHOP = { description: "BEST BUY 0044", merchant: "Best Buy", pfc: null };

// Charges a month apart, newest today.
const everyMonth = (
  n: number,
  cents: number | readonly number[],
  who: Omit<Row, "daysAgo" | "cents">,
) =>
  Array.from({ length: n }, (_, i): Row => ({
    ...who,
    daysAgo: (n - 1 - i) * 30,
    cents: typeof cents === "number" ? cents : cents[i]!,
  }));

// Three people with nothing recurring in their charges: the near-misses for every card that reads
// "this charge comes back".
const NOTHING_RECURS: readonly DetectorPerson[] = [
  made("No charges at all", "an empty statement", []),
  made("Two coffees a year apart", "founder case 1: two Starbucks purchases", [
    { ...COFFEE, daysAgo: 10, cents: 565 },
    { ...COFFEE, daysAgo: 300, cents: 1_130 },
  ]),
  made("One Netflix charge", "a single charge is not a plan yet", [
    { ...NETFLIX, daysAgo: 5, cents: 1_549 },
  ]),
];

// Made-up people beside the sample ones, by detector ("capability:topic").
type MadeSet = { fires?: readonly DetectorPerson[]; silent?: readonly DetectorPerson[] };
const MADE_BASE: Readonly<Record<string, MadeSet>> = {
  "subscriptions:subscriptions": { silent: NOTHING_RECURS },
  "subscriptions:cheaper_tier": {
    // One person per name a service is billed under (held-deploy 82739de, fault 1): ChatGPT billed
    // five months as "ChatGPT" and the newest as "OpenAI" is one row on the Subscriptions page.
    fires: [
      made(
        "ChatGPT under two names",
        "five charges as ChatGPT, the newest as OpenAI: one row on the page",
        [
          ...everyMonth(5, 2_000, CHATGPT).map((r) => ({ ...r, daysAgo: r.daysAgo + 30 })),
          { ...OPENAI, daysAgo: 0, cents: 2_000 },
        ],
      ),
    ],
    silent: NOTHING_RECURS,
  },
  "cost:bill_negotiation": { silent: NOTHING_RECURS },
  "subscriptions:price_increase": {
    fires: [
      made("Netflix goes up", "four steady months, then a higher price", [
        ...everyMonth(5, [1_549, 1_549, 1_549, 1_549, 1_999], NETFLIX),
      ]),
    ],
    silent: [
      made("Netflix at one price", "nothing changed", everyMonth(5, 1_549, NETFLIX)),
      made("A power bill that moves every month", "a bill that follows use is not a price rise", [
        ...everyMonth(5, [8_200, 6_100, 9_900, 7_400, 11_800], POWER),
      ]),
      made("One Netflix charge", "a single charge is not a price rise", [
        { ...NETFLIX, daysAgo: 5, cents: 1_549 },
      ]),
    ],
  },
  "subscriptions:trial_conversion": {
    fires: [
      made("A $1 trial, then Hulu at full price twice", "the trial turned into a plan that bills", [
        { ...HULU, daysAgo: 66, cents: 100 },
        { ...HULU, daysAgo: 36, cents: 1_799 },
        { ...HULU, daysAgo: 6, cents: 1_799 },
      ]),
    ],
    silent: [
      made("Two coffees a year apart", "founder case 1: a small purchase, then a larger one", [
        { ...COFFEE, daysAgo: 300, cents: 100 },
        { ...COFFEE, daysAgo: 10, cents: 1_130 },
      ]),
      made(
        "MasterClass, $1 then $120",
        "founder case 2: one full charge, not on the Subscriptions page",
        [
          { ...MASTERCLASS, daysAgo: 25, cents: 100 },
          { ...MASTERCLASS, daysAgo: 11, cents: 12_000 },
        ],
      ),
      made(
        "Netflix at one price",
        "the first charge was already the full price",
        everyMonth(4, 1_549, NETFLIX),
      ),
    ],
  },
  "cost:duplicate_charge": {
    fires: [
      made("Charged twice at a shop", "the same amount the same day", [
        { ...SHOP, daysAgo: 3, cents: 8_999 },
        { ...SHOP, daysAgo: 3, cents: 8_999 },
      ]),
    ],
    silent: [
      made(
        "The same amount a month apart",
        "a monthly charge, not a double charge",
        everyMonth(2, 8_999, SHOP),
      ),
      made("Twice, then refunded", "the merchant already gave one back", [
        { ...SHOP, daysAgo: 5, cents: 8_999 },
        { ...SHOP, daysAgo: 5, cents: 8_999 },
        { ...SHOP, daysAgo: 3, cents: -8_999 },
      ]),
      made("Two small coffees", "under the minimum", [
        { ...COFFEE, daysAgo: 3, cents: 575 },
        { ...COFFEE, daysAgo: 3, cents: 575 },
      ]),
    ],
  },
};

const LATE_FEE = { description: "LATE PAYMENT FEE", pfc: "BANK_FEES_LATE_FEES" };
const OVERDRAFT = { description: "OVERDRAFT FEE", pfc: "BANK_FEES_OVERDRAFT_FEES" };
const CASH_ADVANCE = { description: "CASH ADVANCE ATM", pfc: "BANK_FEES_CASH_ADVANCE" };
const AFFIRM = { description: "AFFIRM PAYMENT", merchant: "Affirm", pfc: "LOAN_PAYMENTS_BNPL" };
const GROCERY = { description: "NEIGHBORHOOD GROCER", pfc: "FOOD_AND_DRINK_GROCERIES" };
const TMOBILE = {
  description: "T-MOBILE",
  merchant: "T-Mobile",
  pfc: "RENT_AND_UTILITIES_TELEPHONE",
};
const CARD = { on: "card" as const };
const CHECKING = { on: "checking" as const };

// People that fire and stay silent for the spending, bill and fee cards (gate 1, PR 2b).
const MADE_SPENDING: Readonly<Record<string, MadeSet>> = {
  "cost:late_fees": {
    fires: [
      made("A late fee on the card", "one late payment fee", [
        { ...LATE_FEE, ...CARD, daysAgo: 20, cents: 3_900 },
      ]),
    ],
    silent: [
      made("An overdraft fee only", "a different fee", [
        { ...OVERDRAFT, ...CHECKING, daysAgo: 20, cents: 3_400 },
      ]),
      made("A late fee that came back", "money in, not a fee paid", [
        { ...LATE_FEE, ...CARD, daysAgo: 20, cents: -3_900 },
      ]),
      made("A late fee paid, then refunded", "the fee and its refund both in the data: none paid", [
        { ...LATE_FEE, ...CARD, daysAgo: 25, cents: 3_900 },
        { ...LATE_FEE, ...CARD, daysAgo: 20, cents: -3_900 },
      ]),
      made("A late fee given back in two credits", "$39 paid, $19 and $20 returned: none paid", [
        { ...LATE_FEE, ...CARD, daysAgo: 25, cents: 3_900 },
        { ...LATE_FEE, ...CARD, daysAgo: 20, cents: -1_900 },
        { ...LATE_FEE, ...CARD, daysAgo: 19, cents: -2_000 },
      ]),
      made("No fees", "groceries only", everyMonth(3, 5_200, { ...GROCERY, ...CARD })),
    ],
  },
  "debt:cash_advance": {
    fires: [
      made(
        "A cash advance on the card",
        "cash taken from a card, with its fee",
        [
          { description: "CASH ADVANCE ATM", ...CARD, daysAgo: 12, cents: 20_000 },
          { ...CASH_ADVANCE, ...CARD, daysAgo: 12, cents: 1_000 },
        ],
        { checkingCents: 100_000, cardOwedCents: 20_000 },
      ),
    ],
    silent: [
      made(
        "An ATM withdrawal from checking",
        "cash from the person's own account",
        [{ description: "ATM WITHDRAWAL", ...CHECKING, daysAgo: 12, cents: 20_000 }],
        { checkingCents: 100_000 },
      ),
      made(
        "Groceries on the card",
        "an ordinary purchase",
        [{ ...GROCERY, ...CARD, daysAgo: 5, cents: 5_000 }],
        { checkingCents: 100_000 },
      ),
      made("No charges", "nothing to read", [], { checkingCents: 100_000 }),
    ],
  },
  "debt:bnpl": {
    fires: [
      made(
        "Three pay-later installments",
        "three Affirm payments",
        everyMonth(3, 4_500, { ...AFFIRM, ...CHECKING }),
        { checkingCents: 300_000 },
      ),
    ],
    silent: [
      made(
        "Two installments",
        "under the minimum",
        everyMonth(2, 4_500, { ...AFFIRM, ...CHECKING }),
        { checkingCents: 300_000 },
      ),
      made(
        "A refunded installment",
        "money in",
        [
          ...everyMonth(2, 4_500, { ...AFFIRM, ...CHECKING }),
          { ...AFFIRM, ...CHECKING, daysAgo: 1, cents: -4_500 },
        ],
        { checkingCents: 300_000 },
      ),
      made("Groceries", "no pay-later at all", everyMonth(3, 5_200, { ...GROCERY, ...CHECKING }), {
        checkingCents: 300_000,
      }),
    ],
  },
  "cost:phone_plan_cheaper": {
    fires: [
      made(
        "A $70 T-Mobile bill",
        "above T-Mobile's cheapest one-line plan, three months running",
        everyMonth(3, 7_000, { ...TMOBILE, ...CHECKING }),
        { checkingCents: 300_000 },
      ),
      made(
        "A $95 T-Mobile bill",
        "well above its cheapest plan",
        everyMonth(3, 9_500, { ...TMOBILE, ...CHECKING }),
        { checkingCents: 300_000 },
      ),
    ],
    silent: [
      made(
        "A $55 T-Mobile bill",
        "already the cheapest plan",
        everyMonth(3, 5_500, { ...TMOBILE, ...CHECKING }),
        { checkingCents: 300_000 },
      ),
      made(
        "A $190 T-Mobile bill",
        "more lines than one: not a one-line bill",
        everyMonth(3, 19_000, { ...TMOBILE, ...CHECKING }),
        { checkingCents: 300_000 },
      ),
      made(
        "A T-Mobile protection plan",
        "insurance on a phone, not the phone plan",
        everyMonth(3, 7_000, { ...TMOBILE, description: "T-MOBILE PROTECTION 360", ...CHECKING }),
        { checkingCents: 300_000 },
      ),
      made(
        "Another carrier",
        "a bill that is not T-Mobile's",
        everyMonth(3, 7_000, {
          description: "VERIZON WIRELESS",
          merchant: "Verizon Wireless",
          pfc: "RENT_AND_UTILITIES_TELEPHONE",
          ...CHECKING,
        }),
        { checkingCents: 300_000 },
      ),
    ],
  },
};

export const MADE_PEOPLE: Readonly<Record<string, MadeSet>> = { ...MADE_BASE, ...MADE_SPENDING };

// The trap set for one detector: the sample people it fires for and the made-up ones that must
// make it fire; every other sample person and the made-up near-misses that must not.
export function trapSetFor(key: string): DetectorTrapSet {
  const reach = SAMPLE_REACH[key] ?? [];
  const extra = MADE_PEOPLE[key] ?? {};
  return {
    fires: [...reach.map(sample), ...(extra.fires ?? [])],
    silent: [...PERSON_IDS.filter((p) => !reach.includes(p)).map(sample), ...(extra.silent ?? [])],
  };
}

export const TRAP_MIN_FIRES = 2;
export const TRAP_MIN_SILENT = 3;

export const isTrapped = (key: string): boolean => {
  const set = trapSetFor(key);
  return set.fires.length >= TRAP_MIN_FIRES && set.silent.length >= TRAP_MIN_SILENT;
};

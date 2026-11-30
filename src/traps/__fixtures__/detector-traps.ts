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
};

// A person with the renter's accounts and facts and only the charges given: what the transaction
// readers see. Nothing else of the renter's changes, so no other card's cause is added.
function made(name: string, why: string, rows: readonly Row[]): DetectorPerson {
  return {
    name,
    why,
    data: () => {
      const base = inputFor("renter");
      const accountId =
        base.accounts.find((a) => a.type === "credit")?.id ?? base.accounts[0]?.id ?? "acct";
      return {
        ...base,
        liabilities: [],
        transactions: rows.map((r) => ({
          date: addDays(SAMPLE_TODAY, -r.daysAgo),
          amountCents: r.cents,
          description: r.description,
          pfc: r.pfc ?? null,
          accountId,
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
export const MADE_PEOPLE: Readonly<
  Record<string, { fires?: readonly DetectorPerson[]; silent?: readonly DetectorPerson[] }>
> = {
  "subscriptions:subscriptions": { silent: NOTHING_RECURS },
  "subscriptions:cheaper_tier": { silent: NOTHING_RECURS },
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

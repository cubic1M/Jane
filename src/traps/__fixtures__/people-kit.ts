import { addDays } from "@/detection/units";
import type { ProfileInput } from "@/profile/build";
import { SAMPLE_TODAY, inputFor } from "@/profile/sample";
import type { PersonId } from "@/config/people";

// The pieces the trap people are built from (gate 1, src/traps/__fixtures__/detector-traps.ts).

// `skips`: the generic changes (src/traps/change-detectors.test.ts) that do not apply to the person
// because its card rests on a loan or family record, or on the clock, not on charges: "remove" takes
// the charges away, "shift" moves every date by whole months.
export type DetectorPerson = {
  name: string;
  why: string;
  data: () => ProfileInput;
  skips?: readonly ("remove" | "shift")[];
};
export type DetectorTrapSet = {
  fires: readonly DetectorPerson[];
  silent: readonly DetectorPerson[];
};

export const sample = (id: PersonId): DetectorPerson => ({
  name: `sample person ${id}`,
  why: "one of the eight sample people (src/config/people.ts)",
  data: () => inputFor(id),
});

export type Row = {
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
export type Book = { checkingCents: number; cardOwedCents?: number };

// A person with the renter's accounts and facts and only the charges given: what the transaction
// readers see. Nothing else of the renter's changes, so no other card's cause is added.
export function made(name: string, why: string, rows: readonly Row[], book?: Book): DetectorPerson {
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

// Charges a month apart, newest today.
export const everyMonth = (
  n: number,
  cents: number | readonly number[],
  who: Omit<Row, "daysAgo" | "cents">,
) =>
  Array.from({ length: n }, (_, i): Row => ({
    ...who,
    daysAgo: (n - 1 - i) * 30,
    cents: typeof cents === "number" ? cents : cents[i]!,
  }));

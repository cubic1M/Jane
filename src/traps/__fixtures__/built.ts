import { addDays } from "@/detection/units";
import { addMonths } from "./change";
import type { ProfileInput } from "@/profile/build";
import { SAMPLE_TODAY, inputFor } from "@/profile/sample";
import type { DetectorPerson } from "./people-kit";

// People built from nothing but what is given (gate 1): no accounts, charges, loans or answers of
// the renter's, for the cards that read a loan, a policy or a fact the charges alone cannot give.
// `make` gets the data as it stands (the renter's, emptied) and returns what the person has; the
// rest of ProfileInput keeps the renter's shape.
export type Have = Partial<
  Pick<
    ProfileInput,
    | "accounts"
    | "transactions"
    | "liabilities"
    | "told"
    | "familyCredit"
    | "healthPlan"
    | "fsaElectionCents"
    | "unreadPolicyDocuments"
    | "today"
  >
>;
export function built(
  name: string,
  why: string,
  make: (today: string) => Have,
  skips?: DetectorPerson["skips"],
): DetectorPerson {
  return {
    name,
    why,
    skips,
    data: () => ({
      ...inputFor("renter"),
      accounts: [],
      transactions: [],
      liabilities: [],
      told: {},
      familyCredit: undefined,
      healthPlan: null,
      fsaElectionCents: null,
      unreadPolicyDocuments: 0,
      extras: undefined,
      holdings: [],
      ...make(SAMPLE_TODAY),
    }),
  };
}

// One account, one charge: short forms for `built`.
export const account = (
  id: string,
  subtype: string,
  balanceCents: number,
  more: { limitCents?: number } = {},
) => ({
  id,
  name: id,
  type: ["checking", "savings"].includes(subtype)
    ? "depository"
    : subtype === "credit card"
      ? "credit"
      : "loan",
  subtype,
  balanceCents,
  ...more,
});
export const line = (
  accountId: string,
  daysAgo: number,
  amountCents: number,
  description: string,
  pfc: string | null = null,
) => ({
  date: addDays(SAMPLE_TODAY, -daysAgo),
  amountCents,
  description,
  pfc,
  accountId,
});
// A charge a calendar month apart (the same day each month), the newest `from` days ago.
export const monthly = (
  accountId: string,
  n: number,
  amountCents: number,
  description: string,
  pfc: string | null = null,
  from = 5,
) =>
  Array.from({ length: n }, (_, i) => ({
    ...line(accountId, from, amountCents, description, pfc),
    date: addMonths(addDays(SAMPLE_TODAY, -from), -i),
  }));
// Seven monthly paychecks into `accountId`: the income a payment's share is read against.
export const paychecks = (accountId: string, centsEach: number, employer = "ACME CORP PAYROLL") =>
  monthly(accountId, 7, -centsEach, employer, "INCOME_SALARY", 2);

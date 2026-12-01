import { STALE_UPLOAD_DAYS } from "@/config/import";
import {
  CA_CARE_FERA,
  LIFELINE,
  LOW_COST_INTERNET,
  caLimit,
  povertyLine,
} from "@/config/utility-assistance";
import { FEE_WAIVERS, MONTHLY_FEE_SEEN_DAYS } from "@/config/student-money";
import { yearIncomeOf } from "@/detectors/helpers";
import { buildProfile, type ProfileInput } from "@/profile/build";
import { type Have, account, built, line, monthly, paychecks } from "./built";
import type { DetectorPerson } from "./people-kit";

// Gate 1, round 3b: people for the cards that read a household's income against a programme's
// limit (Lifeline, a provider's low-income plan, California's CARE and FERA) and a bank fee a
// deposit may waive. The income at a line is found by asking the profile what a paycheck comes to,
// so a changed rule or limit moves the person with it.

type MadeSet = { fires?: readonly DetectorPerson[]; silent?: readonly DetectorPerson[] };

const CHECK = account("chk", "checking", 400_000);
const PHONE = "RENT_AND_UTILITIES_TELEPHONE";
const INTERNET = "RENT_AND_UTILITIES_INTERNET_AND_CABLE";
const ENERGY = "RENT_AND_UTILITIES_GAS_AND_ELECTRICITY";

type Extra = Partial<Pick<ProfileInput, "householdSize" | "state" | "today">>;
const person = (
  name: string,
  why: string,
  make: () => Have,
  extra: Extra = {},
  skips?: DetectorPerson["skips"],
): DetectorPerson => {
  const base = built(name, why, make, skips);
  return { ...base, data: () => ({ ...base.data(), ...extra }) };
};

// The gross yearly income the cards read for a paycheck of this many cents, a month apart.
const grossOf = (paycheckCents: number, extra: Extra): number => {
  const data = {
    ...built("probe", "", () => ({
      accounts: [CHECK],
      transactions: paychecks("chk", paycheckCents),
    })).data(),
    ...extra,
  };
  return yearIncomeOf(buildProfile(data), data);
};
// The biggest paycheck whose income is at or under a limit (the income only grows with the pay).
const edge = (limit: number, extra: Extra): number => {
  let [lo, hi] = [1_000, 50_000_000];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (grossOf(mid, extra) <= limit) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

const bills = (pfc: string, text: string, cents: number, from = 3) =>
  monthly("chk", 4, cents, text, pfc, from);
const earning = (paycheck: number, rows: Have["transactions"]): Have => ({
  accounts: [CHECK],
  transactions: [...paychecks("chk", paycheck), ...(rows ?? [])],
});

// ---- cost:lifeline ------------------------------------------------------------------------------

const ONE: Extra = { householdSize: 1, state: "OH" };
const lifelineEdge = () => edge(povertyLine(1, LIFELINE.incomeShare), ONE);
const phone = () => bills(PHONE, "VERIZON WIRELESS 0192", 6_000);

const LIFELINE_SET: MadeSet = {
  fires: [
    person(
      "Income at the Lifeline line",
      "one person, the most pay that is still under 135%",
      () => earning(lifelineEdge(), phone()),
      ONE,
    ),
    person(
      "Low pay and an internet bill",
      "well under the line, internet counts too",
      () => earning(60_000, bills(INTERNET, "COMCAST XFINITY 5521", 5_000)),
      ONE,
    ),
  ],
  silent: [
    person(
      "A dollar of pay over the line",
      "just past 135% of the poverty line",
      () => earning(lifelineEdge() + 100, phone()),
      ONE,
    ),
    person("High pay", "far over the line", () => earning(900_000, phone()), ONE),
    person(
      "No phone or internet bill",
      "nothing for Lifeline to take off",
      () => earning(60_000, bills("FOOD_AND_DRINK_GROCERIES", "SAFEWAY 0123", 6_000)),
      ONE,
    ),
    ...LIFELINE.excludedStates.map((state) =>
      person(
        `A person in ${state}`,
        "a state where Lifeline's rule is not offered here",
        () => earning(60_000, phone()),
        { householdSize: 1, state },
      ),
    ),
  ],
};

// ---- cost:low_cost_internet ---------------------------------------------------------------------

const planOf = (isp: string) => LOW_COST_INTERNET.plans.find((p) => p.isp === isp)!;
const internetEdge = () => edge(povertyLine(1, LOW_COST_INTERNET.incomeShare), ONE);
const internet = (text: string, cents: number, from = 3) => bills(INTERNET, text, cents, from);
// Everything this many days further back, so the newest statement is that old.
const stale = (days: number): Have["transactions"] =>
  monthly("chk", 4, 5_000, "COMCAST XFINITY 5521", INTERNET, days);

const LOW_COST_INTERNET_SET: MadeSet = {
  fires: [
    person(
      "Xfinity at the plan line",
      "the most pay still under 200% of the poverty line",
      () =>
        earning(
          internetEdge(),
          internet("COMCAST XFINITY 5521", planOf("Xfinity").priceCents + 1_000),
        ),
      ONE,
    ),
    person(
      "An internet and TV bundle",
      "a plan exists but the saving is not said",
      () => earning(60_000, internet("COMCAST XFINITY TV INTERNET 5521", 9_000)),
      ONE,
    ),
  ],
  silent: [
    person(
      "Pay over the plan line",
      "just past 200% of the poverty line",
      () => earning(internetEdge() + 100, internet("COMCAST XFINITY 5521", 6_000)),
      ONE,
    ),
    person(
      "A bill already under the plan's price",
      "nothing to save",
      () => earning(60_000, internet("COMCAST XFINITY 5521", planOf("Xfinity").priceCents - 1)),
      ONE,
    ),
    person(
      "A provider with no plan listed",
      "no low-income plan to name",
      () => earning(60_000, internet("LOCAL FIBER CO 0042", 6_000)),
      ONE,
    ),
    person(
      "Moved to another provider",
      "the newest bill is not from the one with a plan",
      () =>
        earning(60_000, [
          ...internet("COMCAST XFINITY 5521", 6_000, 90),
          ...internet("LOCAL FIBER CO 0042", 6_000, 3),
        ]),
      ONE,
    ),
    person(
      "Statements long out of date",
      "the bill is not one still paid",
      () => ({
        accounts: [CHECK],
        transactions: [
          ...paychecks("chk", 60_000).map((t) => ({
            ...t,
            date: shiftBack(t.date, STALE_UPLOAD_DAYS + 40),
          })),
          ...stale(STALE_UPLOAD_DAYS + 40),
        ],
      }),
      ONE,
      ["shift"],
    ),
  ],
};
function shiftBack(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

// ---- cost:utility_discount: California's CARE and FERA --------------------------------------------

const CA = (people: number | null): Extra => ({ householdSize: people, state: CA_CARE_FERA.state });
const energy = () => bills(ENERGY, "PG&E ELECTRIC 0042", 15_000);
const careEdge = (people: number) => edge(caLimit(CA_CARE_FERA.care, people), CA(people));

const UTILITY_DISCOUNT: MadeSet = {
  fires: [
    person(
      "One person at the CARE limit",
      "the most pay still under CARE's limit",
      () => earning(careEdge(1), energy()),
      CA(1),
      ["shift"],
    ),
    person(
      "Three people just over CARE, under FERA",
      "FERA's band for a household of three",
      () => earning(careEdge(3) + 100, energy()),
      CA(3),
      ["shift"],
    ),
  ],
  silent: [
    person(
      "One person just over CARE",
      "FERA needs three people, so nothing fits",
      () => earning(careEdge(1) + 100, energy()),
      CA(1),
    ),
    person(
      "Three people over FERA",
      "past both limits",
      () => earning(edge(caLimit(CA_CARE_FERA.fera, 3), CA(3)) + 100, energy()),
      CA(3),
    ),
    person(
      "Someone in another state",
      "CARE is California's",
      () => earning(careEdge(1), energy()),
      { householdSize: 1, state: "OH" },
    ),
    person(
      "No energy bills",
      "nothing for a discount to come off",
      () => earning(careEdge(1), bills("FOOD_AND_DRINK_GROCERIES", "SAFEWAY 0123", 6_000)),
      CA(1),
    ),
    person(
      "Household size not known",
      "no limit to read",
      () => earning(careEdge(1), energy()),
      CA(null),
    ),
    person(
      "After the programme year",
      "today is past the dates the limits are for",
      () => earning(careEdge(1), energy()),
      { ...CA(1), today: "2027-07-01" },
      ["shift"],
    ),
  ],
};

// ---- cost:fee_waiver_met: a monthly fee a deposit may already waive -------------------------------

const BANK = FEE_WAIVERS.find((w) => w.bank === "Chase")!;
const DEPOSIT = BANK.totalCents ?? 50_000;
const feeOn = (deposit: number, daysAgo = 10, bank = "CHASE CHECKING"): Have => ({
  accounts: [{ ...account("chk", "checking", 400_000), name: bank }],
  transactions: [
    line("chk", daysAgo, 1_500, "MONTHLY SERVICE FEE", "BANK_FEES_OTHER_BANK_FEES"),
    line("chk", daysAgo + 7, -deposit, "ACME PAYROLL DIRECT DEP", "INCOME_SALARY"),
  ],
});

const FEE_WAIVER_MET: MadeSet = {
  fires: [
    person("Chase fee, deposits exactly at the rule", "the smallest deposits that waive it", () =>
      feeOn(DEPOSIT),
    ),
    person("Chase fee, deposits well over the rule", "far more than the rule asks", () =>
      feeOn(DEPOSIT * 4),
    ),
  ],
  silent: [
    person("A cent under the rule", "one cent short of the deposits that waive it", () =>
      feeOn(DEPOSIT - 1),
    ),
    person("The fee is old", "past the days a fee is read as still charged", () =>
      feeOn(DEPOSIT, MONTHLY_FEE_SEEN_DAYS + 1),
    ),
    person("A bank with no waiver listed", "no rule to say it met", () =>
      feeOn(DEPOSIT, 10, "LOCAL CREDIT UNION CHECKING"),
    ),
    person("No fee charged", "nothing to waive", () => ({
      accounts: [{ ...account("chk", "checking", 400_000), name: "CHASE CHECKING" }],
      transactions: [line("chk", 17, -DEPOSIT, "ACME PAYROLL DIRECT DEP", "INCOME_SALARY")],
    })),
  ],
};

export const MADE_UTILITY_AID: Readonly<Record<string, MadeSet>> = {
  "cost:lifeline": LIFELINE_SET,
  "cost:low_cost_internet": LOW_COST_INTERNET_SET,
  "cost:utility_discount": UTILITY_DISCOUNT,
  "cost:fee_waiver_met": FEE_WAIVER_MET,
};

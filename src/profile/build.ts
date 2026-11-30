import { REGULAR_PAYER_PERSON_WORD } from "@/config/detection";
import { HSA_DEPOSIT } from "@/config/health-taxes";
import { FIT_CARD_PAYMENT_SHARE } from "@/config/fit";
import { TROUBLE_MONEY_LEFT_DAYS } from "@/config/debt-trouble";
import { moneyLeftOver, troubleReason } from "@/planning/debt-trouble";
import {
  AGE_BAND_FROM,
  APPROACHING_ASSETS_CENTS,
  APPROACHING_PAYOFF_YEARS,
  BUSINESS_DEPOSITS_MIN,
  EARNER_ACTIVE_DAYS,
  CAR_WORDS,
  PENSION_PATTERN,
  PROFILE_MONTHS,
  ONE_OFF_PAY,
  RETIREMENT_LUMP_SUM,
  PAYROLL_SERVICES,
  SALARY_DEPOSITS_MIN,
  STARTING_MAX_INCOME_CENTS,
  STARTING_MAX_SAVED_CENTS,
  TOLD_AGE_APPROACHING_FROM,
  TOLD_AGE_RETIRED_FROM,
  TOLD_AGE_STARTING_BELOW,
  UNEVEN_DEPOSITS_MIN,
  TROUBLE_DEBT_MONTHS,
} from "@/config/profile";
import type { WorthKind } from "@/detectors/contract";
import type { Relief } from "@/config/disasters";
import type { DraftFinding } from "@/planning/draft-return";
import type { NeedPolicy } from "@/lib/insurance/need/types";
import type { EvaluateOptions } from "@/planning/tax-engine/evaluate";
import type { TaxHousehold } from "@/planning/tax-engine/facts";
import { countyFromPayments, countyOf } from "@/planning/disasters";
import { confidenceOf, evidenceText, type Source } from "./confidence";
import { FACT_SPECS, type FactKey, factSpec } from "./facts";
import { coupleSigns, payingTogether } from "@/planning/tax-profile";
import { addDays } from "@/lib/dates";
import { employerName } from "./employer-name";
import { stateOfPayments } from "./home-state";
import { latestByPayer, payKeyOf, stoppedPayers } from "./stopped-payers";
import { payOnSchedule, type PayOnSchedule } from "./pay-on-schedule";
import { normalizeMerchant } from "@/data-sources/merchant";
import type { PolicyKind } from "@/config/insurance";
import { insurerKind } from "@/insights/found-policies";
import { lifeEventGuesses } from "@/insights/life-signals";
import type { DetectionInput } from "@/detection/types";
import { monthsBetweenLines } from "@/detection/units";
import {
  CAR_SIGNAL,
  KIDS_SIGNALS,
  NEW_BABY_RECENT_DAYS,
  UNIVERSITY_PAY,
} from "@/config/life-facts";
import {
  commuteReading,
  eatingReading,
  fitnessReading,
  healthCostReading,
  hitsOf,
  kidsReading,
  ownerBills,
  petReading,
  sideGigReading,
  studentReading,
  travelReading,
} from "./life-facts";

// The word that says one person paid another (src/categorize/regular-payers.ts reads the same).
const PERSON_PAID = new RegExp(`\\b${REGULAR_PAYER_PERSON_WORD}\\b`, "i");

// The picture of you (spec step 253): one profile per person, built from their
// transactions, accounts, loans and answers. Pure: the loader (src/lib/profile.ts) gathers
// the rows. Every fact says where it came from (seen in the data, told by the person, or
// guessed from other facts) and how sure Jane is, worked out from the evidence.

// One row of the Subscriptions and regular bills page (src/detectors/recurring-source.ts).
export type RecurringRow = {
  merchantKey: string;
  // On the page's subscriptions list, not only among the regular bills.
  subscription: boolean;
  lastAmountCents: number;
  // At the charge's own cadence (the page's figure): last price times how often it comes.
  annualCostCents: number;
};

export type ProfileTx = {
  date: string;
  amountCents: number;
  description: string;
  pfc: string | null;
  accountId: string;
  // The cleaned merchant name, where one was read; messages name a charge by it.
  merchantName?: string | null;
  // From an uploaded statement, not a linked bank: the person's day it was uploaded. It marks
  // the line as an upload's, which reaches its last line (reachOf).
  uploadedOn?: string;
};
type ProfileAccount = {
  id: string;
  // What the bank calls it ("Inherited IRA"); read for a few tax signals (step 268).
  name?: string;
  // The bank it's at, as the link names it ("Chase"); absent for an upload or when not loaded.
  institution?: string | null;
  type: string;
  subtype: string | null;
  balanceCents: number;
  // False when the bank (or the uploaded file) gave no balance, so balanceCents is a stand-in 0
  // (overnight upload QA: card CSVs and some checking exports carry none). Absent: known.
  balanceKnown?: boolean;
  // A card's limit, when the bank says (spec step 260); undefined or null when unknown.
  limitCents?: number | null;
};
// A holding with what it cost, for taxes on gains and losses (step 261).
export type ProfileHolding = {
  accountId: string;
  valueCents: number;
  basisCents: number | null;
  // Spec step 262: which fund it is, and whether it is cash, for the fund detectors.
  ticker?: string | null;
  isCash?: boolean;
};
export type ProfileLiability = {
  accountId: string;
  kind: string;
  aprBps: number | null;
  hasPmi: boolean | null;
  payoffDate: string | null;
  // What's due each month as the bank says (a card's minimum); absent when not loaded.
  minimumCents?: number | null;
  // Student loans (Plaid Liabilities): the loan's name ("Direct Subsidized"), its repayment plan
  // and status as Plaid names them; absent when not loaded.
  description?: string | null;
  // YYYY-MM-DD, as the bank gives it.
  originationDate?: string | null;
  repaymentPlan?: string | null;
  loanStatus?: string | null;
  // When the status ends (a grace period's last day), YYYY-MM-DD; absent when not loaded.
  loanStatusEndDate?: string | null;
  // The interest paid since January 1, as the lender reports it, the day it was read and the
  // loan's last payment (YYYY-MM-DD); absent when not loaded.
  ytdInterestPaidCents?: number | null;
  ytdInterestReadOn?: string | null;
  lastPaymentDate?: string | null;
};
// What the person told Jane: corrections on the profile and answers in other places.
export type Told = Partial<Record<FactKey, string | number | boolean>>;

export type ProfileInput = {
  today: string;
  // The report's open findings (src/detection/engine.ts), for the figure a suggestion on the same
  // topic shares with it (src/detectors/helpers.ts reportsWorth). Absent when not read.
  findings?: readonly {
    type: string;
    annualSavingsCents: number | null;
    confidence: "high" | "medium" | "low";
    // A bill finding's: a medical bill checked against a plan (once, not a yearly rate), or the
    // phone or internet bill above its typical price.
    dispute?: boolean;
    bill?: { merchant: string; monthlyCents: number; typicalHighCents: number };
  }[];
  transactions: readonly ProfileTx[];
  accounts: readonly ProfileAccount[];
  liabilities: readonly ProfileLiability[];
  // Optional: what each account holds. Absent when the loader did not read holdings.
  holdings?: readonly ProfileHolding[];
  // Spec step 236: what the person asked Jane to leave out of their funds (keys in
  // src/config/values.ts), when they have said.
  valuesExcludes?: readonly string[];
  // Spec step 237: ids of the accounts that have a beneficiary named. Absent when the loader
  // did not read them.
  namedAccountIds?: readonly string[];
  told: Told;
  // Two-letter US state from the tax profile, and how many people the household has (the person,
  // a spouse on a joint return, dependants); absent or null when not known.
  state?: string | null;
  householdSize?: number | null;
  // False: children are counted but no child's age is recorded, so whether childcare counts for
  // the care credit or a dependent care FSA (a child under 13) is not known. Absent: not loaded.
  childAgesKnown?: boolean;
  // What else is known about the person's setup in Jane (step 264); a sample person's is
  // given by ./sample.ts.
  extras?: {
    householdMembers: number;
    // The employer match left on the table at this year's pace, from the person's employer plan
    // and contributions (the same calculation as the chat's answer). Null: no plan known;
    // absent: not loaded (the sample people), so the detector assumes.
    matchPace?: {
      missedCents: number;
      payCents: number;
      matchRate: number;
      fullMatchRate: number;
      employeeRate: number;
    } | null;
    // RSU withholding that falls short, from the person's vests this year or, with none known,
    // an assumed share of their stock plan (the same figure as the chat's answer). Null: none.
    // The tax left to cover (src/lib/tax-set-aside.ts), the same figure Safe to spend holds back.
    // Absent: not loaded (the sample people).
    taxSetAside?: {
      year: number;
      status: "needed" | "covered" | "unknown" | "no_income";
      advice: boolean;
      holdCents: number;
      taxSoFarCents: number;
      paidSoFarCents: number;
      keptApartCents: number;
      withholdingKnown: boolean;
      unknowns: readonly string[];
      confidence: { percent: number; reason: string };
    };
    // What the person's subscriptions cost in a year, as the subscriptions page and the chat
    // count them (recurring charges that are subscriptions). Absent: not loaded.
    subscriptions?: {
      yearlyCents: number;
      count: number;
      // The page's own rows (src/detectors/recurring-source.ts): every card that calls a charge
      // a subscription or a recurring charge may name only one of these.
      recurring?: readonly RecurringRow[];
    } | null;
    // A year of interest on the person's cards from their balances and rates (the chat's
    // figure). Null: not available, so the interest charges seen are used. Absent: not loaded.
    cardInterestYearCents?: number | null;
    // Cards (account ids) not in cardInterestYearCents because their balance or rate isn't
    // known: their interest is counted from the charges seen. Absent: none.
    cardInterestUnknownCards?: readonly string[];
    // What Jane's open reshops of car and home cover would save a year (the switch card's and
    // the chat's figure); 0 when there are none. Absent: not loaded.
    insuranceShopSavingCents?: number;
    // The policies they have, for the cover-need gaps (spec step 277). Absent: not loaded.
    coverPolicies?: readonly NeedPolicy[];
    // What doesn't add up in the person's data (spec step 238), from the daily books check.
    // Absent: not loaded.
    books?: readonly { kind: string; words: string; accountId: string | null }[];
    // Disaster relief declarations from the person's feed (spec step 270): the stand-in's
    // samples for demo-bank people, none for anyone else. Absent: not loaded.
    disasterRelief?: readonly Relief[];
    // This year's contributions an HSA's bank reports on the account itself (investment
    // transactions, taxes QA). Absent: not loaded; null: no HSA.
    hsaContributions?: { cents: number; count: number } | null;
    // The latest confirmed draft return's check (spec step 272): what it found, by line, with the
    // tax each changes. Null: no checked draft. Absent: not loaded.
    draftReturn?: { year: number; findings: readonly DraftFinding[] } | null;
    // The value of what they own (a home, cars), added to their net worth for the umbrella.
    ownedValueCents?: number;
    // The person already has a practice portfolio (step 296). Absent: not loaded.
    hasPracticePortfolio?: boolean;
    // Whether the household chose how shared bills split (spec step 242). Absent: not loaded.
    splitChosen?: boolean;
    // Savings goals still on the way (spec step 241), in the order they're funded, and the
    // room the year plan has for them this month. Absent: not loaded.
    goals?: readonly {
      id: string;
      name: string;
      leftCents: number;
      wantedMonth: string;
      monthlyCents: number;
    }[];
    goalRoomCents?: number | null;
    // Last month's close (spec step 244): closed, waiting or none yet. Absent: not loaded.
    lastCloseStatus?: "closed" | "waiting" | null;
    rsuGap?: {
      vestedCents: number;
      shortfallCents: number;
      marginalRate: number;
      assumed: boolean;
      stockCents: number;
    } | null;
    // The practice scan's ideas waiting for the person, newest first. Absent: not loaded.
    practiceIdeas?: readonly PracticeIdea[];
  };
  // Policies read from uploaded documents that wait for the person's confirm (spec step 259).
  unreadPolicyDocuments?: number;
  // The person's health plan terms and FSA election, where Jane has them (spec step 259):
  // from a confirmed policy and the pay stub. null/absent when it hasn't.
  healthPlan?: {
    label: string;
    deductibleCents: number;
    outOfPocketMaxCents: number | null;
    coinsurance: number;
  } | null;
  fsaElectionCents?: number | null;
  // The household's tax facts (src/lib/tax-facts/), by tax year: the year the person is working on
  // (defaultTaxYear of their day) and, from January to April, the calendar year just begun. Absent
  // when not loaded (the sample people).
  taxHouseholds?: Readonly<Record<number, TaxHousehold>>;
  // What the credit rules are priced on, by tax year: the estimate's own AGI, earned income and tax
  // before credits (src/lib/tax-rule-figures.ts), built for a year only when a rule reads them for
  // that household. Absent when not loaded (the sample people); a year missing here, with a rule
  // that reads them, means the estimate could not be made: the rule is not run (findings.ts).
  taxFigures?: Readonly<Record<number, EvaluateOptions>>;
  // The latest credit score pulled (spec step 116), so detectors price loans by the same band
  // as the chat and the pages; null before a pull, absent when not loaded (the sample people).
  creditScore?: number | null;
  // The person turned rent reporting on (spec step 248).
  rentReportingOn?: boolean;
  // Spec step 249: people the person has an authorized user or first card for, and what they
  // co-signed (owed, in cents) for someone.
  familyCredit?: {
    helped: number;
    cosignedOwedCents: number;
    cosignedMissed: number;
    // The co-signed loans' payments a month: lenders count them as the person's own debt.
    cosignedPaymentCents?: number;
  };
};

// One idea from the practice portfolio's scan waiting for the person (Phase AW, Stage A): a flag
// kept as "suggested", with its short forms, numbers, caps and how sure Jane is.
export type PracticeIdea = {
  key: string;
  kind: string;
  scannedAt: string;
  // What the kind is called ("Put idle cash to work").
  label: string;
  headline: string;
  short: string;
  worthCents: number;
  worthKind: WorthKind;
  figures: readonly { label: string; value: string }[];
  caps: readonly string[];
  confidence: { percent: number; reason: string };
  // How many practice trades a Yes places (0: it opens the settings instead).
  trades: number;
};

type FactValue = string | number | boolean | null;
export type Fact = {
  key: FactKey;
  label: string;
  value: FactValue;
  source: Source;
  // A whole percentage worked out from the evidence (src/profile/confidence.ts).
  confidence: number;
  // Why, in a few words: "12 payroll deposits in 12 months of data".
  evidence: string;
};
export type Profile = {
  facts: Record<FactKey, Fact>;
  today: string;
  // Calendar months of data, for "in N months of data" and confidence.
  months: number;
  // The months a rate is spread over (monthsForRate): the real span of a short history. Absent
  // on profiles made by hand; rateMonthsOf falls back to months.
  rateMonths?: number;
  // The pay on a schedule monthly income counts by its schedule (./pay-on-schedule.ts), for saying
  // how it was worked out. Absent when income is an average (or on profiles made by hand).
  paySchedules?: PayOnSchedule[];
};

// What a monthly or yearly rate divides by (night QA 10-30: Aug 1 to Oct 26 is "2 months" by the
// calendar, so payments, premiums and interest read 1.5 times their pace).
export const rateMonthsOf = (profile: Pick<Profile, "months" | "rateMonths">) =>
  profile.rateMonths ?? Math.max(1, profile.months);

// How many months the data covers, up to a year: the days from the first day to today, in average
// months. The one count, here and on the report (debugger 10-30: one page said "11 months of
// data" by calendar months, Nov to Oct, and "12 months" by days, for the same year).
// Whole months, with a few days' slack so a statement a few days short of a month still counts
// (a year from Nov 2 to Oct 28 is 12), and a part month never rounds up (3.5 months is 3: thin
// data stays modest).
const MONTH_SLACK = 0.2;
export function monthsCovered(first: string, today: string): number {
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000;
  const months = Math.floor((days + 1) / (365.25 / 12) + MONTH_SLACK);
  return Math.min(PROFILE_MONTHS, Math.max(1, months));
}

// The last day the statements reach, never past today (review 10-30: statements from Jan to Mar
// seen in October read as "10 months of data", and rates were spread over ten months).
// Statements whose newest line is within STALE_AFTER_DAYS of today still reach today (a quiet
// week isn't missing data); older ones end a few days after their last line, where a statement
// period closes.
export const STALE_AFTER_DAYS = 35;
const STATEMENT_TAIL_DAYS = 7;
function lastDayOf(txs: readonly ProfileTx[], today: string): string {
  return reachOf(txs, today);
}

// Where these lines reach, to count a window back from. A linked bank's while its newest line is
// recent reach today (statementsEnd). An uploaded statement reaches its last line, whenever it's
// read and whenever it came in: counted to today instead, an upload's history grew a day each day
// it sat, so its paced figures drifted with nothing new (debug 2, 11-16: five $12 fees from Jun 1
// to Oct 20 read "$120/yr" on Nov 16, $144 really, falling a little each day until day 35); and
// counted to the day it was uploaded, the same file gave another cushion a day later (debug 2,
// 11-19: S4's "$4,971.36" uploaded Nov 18, "$4,919.01" uploaded Nov 19). The days after the last
// line hold nothing the file shows.
export function reachOf(
  txs: readonly { date: string; uploadedOn?: string }[],
  today: string,
): string {
  let linked = "";
  let upload = "";
  for (const t of txs) {
    if (t.date > today) continue;
    if (t.uploadedOn) {
      if (t.date > upload) upload = t.date;
    } else if (t.date > linked) linked = t.date;
  }
  if (!upload) return statementsEnd(linked, today);
  const bank = linked ? statementsEnd(linked, today) : "";
  return bank > upload ? bank : upload;
}

const statementClose = (last: string) =>
  new Date(Date.parse(`${last}T00:00:00Z`) + STATEMENT_TAIL_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);

// Where a linked bank's statements whose newest line is `last` reach.
export function statementsEnd(last: string, today: string): string {
  if (!last || last >= today) return today;
  const gap = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) / 86_400_000;
  if (gap <= STALE_AFTER_DAYS) return today;
  return statementClose(last);
}

export function monthsOfData(txs: readonly ProfileTx[], today: string): number {
  if (txs.length === 0) return 0;
  const first = txs.reduce((a, t) => (t.date < a ? t.date : a), today);
  return monthsCovered(first, lastDayOf(txs, today));
}

// The months a monthly rate is spread over. A full year is the calendar count; a shorter history
// uses the real span in days, because the calendar count rounds a 90-day history to two or three
// "months" and a rate taken over two would read a third too high.
export function monthsForRate(txs: readonly ProfileTx[], today: string): number {
  const whole = monthsOfData(txs, today);
  if (whole === 0 || whole >= PROFILE_MONTHS) return whole;
  const first = txs.reduce((a, t) => (t.date < a ? t.date : a), today);
  const last = lastDayOf(txs, today);
  const days = (Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000;
  return Math.max(1, (days + 1) / (365.25 / 12));
}

// The months pay off any schedule is spread over: a short history's span between its first and newest
// lines (monthsBetweenLines, as Home's "about this a month" reads it), never to today, so with no new
// data the month holds still (debug 2, sweep 13: $1,376.80 on Nov 20, $1,351.82 on Nov 21); a year or
// more, the calendar count as other rates.
export function payMonths(txs: readonly ProfileTx[], today: string): number {
  if (monthsOfData(txs, today) === 0) return 1;
  const first = txs.reduce((a, t) => (t.date < a ? t.date : a), today);
  const newest = txs.reduce((a, t) => (t.date > a && t.date <= today ? t.date : a), first);
  // A year is reached by the lines alone (first to newest), not by the days since: counted to
  // today, a linked bank's history crossed into a "year" with no new line and the month jumped
  // (11.5 to 12 between Dec 16 and Dec 31 for lines that ended Dec 16).
  if (monthsCovered(first, newest) >= PROFILE_MONTHS) return PROFILE_MONTHS;
  return monthsBetweenLines(first, newest);
}

// The year that ends at the newest line, never after today. Ending it at today lost a day: data
// that runs to yesterday (a bank's usual) left out last year's payday on the day this year's is
// due and not in yet, so pay read 23 paychecks a year, not 24 (debugger 11-15: the demo person's
// income fell 4% at midnight and the car refinance was turned down, over the debt limit).
// A payment that says a car: its loan, gas, or car words, parking, tolls, cover and upkeep
// (src/config/life-facts.ts).
// Money going out only: a refund from an auto parts store is not a car.
const isCarSign = (t: ProfileTx) =>
  t.amountCents > 0 &&
  (t.pfc === "LOAN_PAYMENTS_CAR_PAYMENT" ||
    t.pfc === "TRANSPORTATION_GAS" ||
    CAR_WORDS.test(t.description) ||
    hitsOf([t], CAR_SIGNAL).matches > 0);

// How many of the year's payments say a car, as has_car counts them: what a card resting on
// that guess can weigh (debugger 11-16: one Shell charge made "Check your car is insured").
export function carSignCount(input: Pick<ProfileInput, "transactions" | "today">): number {
  return inYear(input.transactions, input.today).filter(isCarSign).length;
}

const inYear = (txs: readonly ProfileTx[], today: string) => {
  const end = txs.reduce((a, t) => (t.date > a && t.date <= today ? t.date : a), "") || today;
  const cutoff = `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
  return txs.filter((t) => t.date > cutoff && t.date <= today);
};

// Debt payments are averaged over this many days before today.
const TROUBLE_PAYMENT_DAYS = 90;

const yearsUntil = (today: string, day: string) =>
  (Date.parse(day) - Date.parse(today)) / (365.25 * 86_400_000);

// The payments as the life-event guesses (spec step 100) read them, so a recent move or a new baby
// is worked out by the one code the "life events" suggestion uses too.
function detectionInputOf(input: ProfileInput, txs: readonly ProfileTx[]): DetectionInput {
  return {
    asOf: input.today,
    accounts: input.accounts.map((a) => ({
      id: a.id,
      name: a.id,
      type: a.type,
      subtype: a.subtype,
      currentBalanceCents: a.balanceCents,
    })),
    transactions: txs.map((t, i) => ({
      id: `${i}`,
      accountId: t.accountId,
      plaidTransactionId: null,
      date: t.date,
      amountCents: t.amountCents,
      description: t.description,
      merchantName: null,
      pfcPrimary: null,
      pfcDetailed: t.pfc,
      categorySource: null,
      ...(t.uploadedOn ? { uploadedOn: t.uploadedOn } : {}),
    })),
    recurringStreams: [],
  };
}

// A new baby: the life-event guess (baby merchants plus a hospital bill, spec step 100), or baby
// goods bought lately and nothing for children before them.
function babyReading(input: ProfileInput, txs: readonly ProfileTx[], today: string) {
  const guess = lifeEventGuesses(detectionInputOf(input, txs)).find((g) => g.kind === "new_baby");
  if (guess) {
    return {
      value: true,
      source: "seen" as const,
      what: "baby-goods and hospital payments",
      matches: guess.signals.length,
    };
  }
  const goods = hitsOf(txs, KIDS_SIGNALS.babyGoods);
  const recent = goods.txs.filter((t) => t.date > addDays(today, -NEW_BABY_RECENT_DAYS));
  const earlier = txs.filter((t) => t.date <= addDays(today, -NEW_BABY_RECENT_DAYS));
  const older = Object.values(KIDS_SIGNALS).some((signal) => hitsOf(earlier, signal).matches > 0)
    ? [1]
    : [];
  // The same two limits as everywhere else a signal is read: this many payments in this many months.
  const recentMonths = new Set(recent.map((t) => t.date.slice(0, 7))).size;
  if (
    recent.length >= KIDS_SIGNALS.babyGoods.minMatches &&
    recentMonths >= KIDS_SIGNALS.babyGoods.minMonths &&
    recent.length === goods.matches &&
    older.length === 0
  ) {
    return {
      value: true,
      source: "guessed" as const,
      what: "baby-goods payments",
      matches: recent.length,
    };
  }
  return {
    value: false,
    source: "guessed" as const,
    what: "baby-goods payments",
    matches: recent.length,
  };
}

type IncomePattern = "salary" | "uneven" | "business" | "pension" | "unknown";

// What every part of the profile reads, and how it records a fact: set() from the data (or what
// the person told, which wins), unknown() for one neither shows.
type Builder = {
  input: ProfileInput;
  txs: ProfileTx[];
  months: number;
  facts: Record<FactKey, Fact>;
  count: (f: (t: ProfileTx) => boolean) => number;
  set: (key: FactKey, value: FactValue, source: Source, what: string, matches: number) => void;
  unknown: (key: FactKey) => void;
};

// Income.
function incomeFacts(b: Builder) {
  const { txs, months, set, unknown } = b;
  const { today } = b.input;
  const income = txs.filter((t) => t.amountCents < 0 && t.pfc?.startsWith("INCOME_"));
  const pension = income.filter(
    (t) =>
      (t.pfc === "INCOME_RETIREMENT_PENSION" || PENSION_PATTERN.test(t.description)) &&
      !RETIREMENT_LUMP_SUM.test(t.description),
  );
  // Military pay is a salary from one employer; retired pay isn't (PENSION_PATTERN reads that).
  const salary = income.filter(
    (t) =>
      t.pfc === "INCOME_SALARY" ||
      (t.pfc === "INCOME_MILITARY" && !PENSION_PATTERN.test(t.description)),
  );
  // Whether a paycheck has stopped goes by where the data ends: an old statement isn't a lost job.
  const dataEnds = txs.reduce((latest, t) => (t.date > latest ? t.date : latest), "");
  const stillPaidSince = addDays(dataEnds || today, -EARNER_ACTIVE_DAYS);
  // The same answer the tax estimate gives (./stopped-payers.ts).
  const stoppedPaying = stoppedPayers(salary, dataEnds || today);
  const paying = salary.filter((t) => !stoppedPaying.has(payKeyOf(t.description)));
  const contractor = income.filter(
    (t) => t.pfc === "INCOME_CONTRACTOR" || t.pfc === "INCOME_GIG_ECONOMY",
  );
  const otherIncome = income.filter(
    (t) => t.pfc === "INCOME_OTHER" && !PENSION_PATTERN.test(t.description),
  );
  const moneyIn = (from: typeof income) => from.reduce((s, t) => s + Math.abs(t.amountCents), 0);
  // A shop that also sells a little on Etsy is still a shop: going by count alone, 12 small payouts
  // made $128,000 of card sales read as take-home pay (debugger 11-05).
  const mostlySales =
    otherIncome.length >= BUSINESS_DEPOSITS_MIN && moneyIn(otherIncome) > moneyIn(contractor);
  let pattern: IncomePattern = "unknown";
  let patternMatches = 0;
  // Salaried while a job still pays; a new job counts its old one's paychecks as the same pattern.
  const stillSalaried = paying.length > 0 && salary.length >= SALARY_DEPOSITS_MIN;
  if (pension.length > 0 && !stillSalaried) {
    pattern = "pension";
    patternMatches = pension.length;
  } else if (stillSalaried) {
    pattern = "salary";
    patternMatches = salary.length;
  } else if (contractor.length >= UNEVEN_DEPOSITS_MIN && !mostlySales) {
    pattern = "uneven";
    patternMatches = contractor.length;
  } else if (otherIncome.length >= BUSINESS_DEPOSITS_MIN) {
    pattern = "business";
    patternMatches = otherIncome.length;
  }
  if (pattern === "unknown") unknown("income_pattern");
  else set("income_pattern", pattern, "seen", "deposits", patternMatches);

  // Employers still paying: an old one that stopped is a job change, not another earner.
  // One payer per key (./stopped-payers.ts), named from its latest paycheck. Counted back from
  // where the data ends, as above (gate C's calendar sweep, 11-16: from today, the employer and
  // the earners became "not known yet" six weeks after the last sync).
  const employers = new Map<string, number>();
  const latestPaid = latestByPayer(salary);
  for (const t of salary) {
    const latest = latestPaid.get(payKeyOf(t.description))!;
    const name = employerName(latest.description);
    if (latest.date >= stillPaidSince) employers.set(name, (employers.get(name) ?? 0) + 1);
  }
  // A payroll service still counts as a job below, but it isn't who they work for.
  const topEmployer = [...employers.entries()]
    .filter(([name]) => !PAYROLL_SERVICES.test(name))
    .sort((a, b) => b[1] - a[1])[0];
  if (topEmployer) set("employer", topEmployer[0], "seen", "paychecks", topEmployer[1]);
  else unknown("employer");
  const earners = employers.size;
  if (earners > 0) set("earners", earners, "seen", "payroll names", salary.length);
  else unknown("earners");

  // Not money a person sends by Zelle, which regular payers file as other income (a tenant's rent,
  // debugger 11-02): the tax estimate leaves it out as income it can't place, and so does this (gate
  // B, 11-18: a monthly $400 from family read as "about $1,759 a month … from your salary at UNIV OF
  // CALIF", and the Saver's cards' "income near $27,444.46", where pay was about $1,350).
  const fromAPerson = (t: ProfileTx) => t.pfc === "INCOME_OTHER" && PERSON_PAID.test(t.description);
  const regularIncome = income.filter(
    (t) =>
      !fromAPerson(t) &&
      !(t.pfc === "INCOME_TAX_REFUND" || t.pfc === "INCOME_INTEREST_EARNED") &&
      !ONE_OFF_PAY.test(t.description) &&
      !RETIREMENT_LUMP_SUM.test(t.description),
  );
  // Once a paycheck has stopped, a year's average says what used to come in (debugger 11-02: $5,818
  // a month for someone on $1,950 of benefits). What's come in lately, as a month.
  const lately = regularIncome
    .filter((t) => t.date > stillPaidSince)
    .reduce((s, t) => s - t.amountCents, 0);
  // Pay on a schedule is a month by its schedule (./pay-on-schedule.ts); the rest, its average.
  const onSchedule = payOnSchedule(regularIncome, dataEnds || today);
  const offSchedule = regularIncome
    .filter((t) => !onSchedule.covered.has(t))
    .reduce((s, t) => s - t.amountCents, 0);
  const bySchedule = months > 0 && stoppedPaying.size === 0;
  const monthlyIncome =
    months === 0
      ? 0
      : stoppedPaying.size > 0
        ? Math.round((lately * 30) / EARNER_ACTIVE_DAYS)
        : onSchedule.monthCents + Math.round(offSchedule / payMonths(txs, today));
  if (income.length > 0) set("monthly_income", monthlyIncome, "seen", "deposits", income.length);
  else unknown("monthly_income");
  const paySchedules = bySchedule && income.length > 0 ? onSchedule.schedules : [];
  return { income, salary, earners, pattern, monthlyIncome, paySchedules };
}

// Household and home.
function householdFacts(
  b: Builder,
  { income, salary, earners }: { income: ProfileTx[]; salary: ProfileTx[]; earners: number },
) {
  const { txs, facts, count, set, unknown } = b;
  const { accounts, liabilities } = b.input;
  const kids = kidsReading(txs);
  set("has_children", kids.value, kids.source, kids.what, kids.matches);
  const hasChildren = facts.has_children.value === true;
  const household = hasChildren ? "family" : earners >= 2 ? "couple" : "single";
  set(
    "household",
    household,
    "guessed",
    hasChildren ? kids.what : "payroll names",
    hasChildren ? kids.matches : earners,
  );

  // A partner: the signs the tax estimate takes as a couple (a joint account, two employers paying
  // together), read by the same function (coupleSigns), so a card and the estimate file the person
  // alike. What the person says about a partner wins (set() takes a told answer).
  const signs = coupleSigns({
    jointAccounts: accounts.filter((a) => /joint/i.test(a.name ?? "")).length,
    payrollNames: payingTogether(salary),
  });
  if (signs.length > 0) set("has_partner", true, "seen", signs.join(" and "), signs.length);
  else unknown("has_partner");

  const mortgageAccounts = accounts.filter((a) => a.subtype === "mortgage");
  const mortgageLiab = liabilities.find((l) => l.kind === "mortgage");
  const rent = count(
    (t) =>
      t.pfc === "RENT_AND_UTILITIES_RENT" &&
      /RENT|APARTMENTS|PROPERT/i.test(t.description) &&
      !/HOME RENT/i.test(t.description),
  );
  const mortgagePayments = count((t) => t.pfc === "LOAN_PAYMENTS_MORTGAGE_PAYMENT");
  const homeRent = count((t) => /HOME RENT/i.test(t.description));
  if (mortgageAccounts.length > 0 || mortgagePayments > 0) {
    set(
      "housing",
      "own",
      "seen",
      "mortgage payments",
      Math.max(mortgagePayments, mortgageAccounts.length),
    );
  } else if (ownerBills(txs).seen && rent + homeRent === 0) {
    // Dues and property tax with no rent: the bills of someone who owns.
    set(
      "housing",
      "own",
      "seen",
      "homeowner dues and property tax payments",
      ownerBills(txs).matches,
    );
  } else if (rent + homeRent > 0) {
    set("housing", "rent", "seen", "rent payments", rent + homeRent);
  } else if (accounts.length > 0 && income.some((t) => PENSION_PATTERN.test(t.description))) {
    // No rent, no mortgage, a pension: owns outright, a guess.
    set("housing", "own", "guessed", "rent or mortgage payments", 0);
  } else if (ownerBills(txs).met) {
    // A little property tax or dues and nothing else to go on: a guess.
    set(
      "housing",
      "own",
      "guessed",
      "homeowner dues and property tax payments",
      ownerBills(txs).matches,
    );
  } else unknown("housing");
  if (mortgageLiab?.aprBps != null)
    set("mortgage_rate_bps", mortgageLiab.aprBps, "seen", "mortgage records", 1);
  else unknown("mortgage_rate_bps");
  if (mortgageLiab?.hasPmi != null)
    set("has_pmi", mortgageLiab.hasPmi, "seen", "mortgage records", 1);
  else unknown("has_pmi");

  const carSigns = count(isCarSign) + accounts.filter((a) => a.subtype === "auto").length;
  // Still a guess however many signs: gas can be a borrowed or rented car, and the cover
  // suggestions read this as "probably" (the insurance lane's tests rest on it).
  set("has_car", carSigns > 0, "guessed", "car payments, gas, tolls or auto cover", carSigns);
  const pet = petReading(txs);
  set("has_pet", pet.value, pet.source, pet.what, pet.matches);
  return { hasChildren, mortgageLiab };
}

// The rest of the picture of their life, from their payments.
function lifeFacts(b: Builder) {
  const { input, txs, months, facts, set, unknown } = b;
  const { today } = b.input;
  const baby = txs.length > 0 ? babyReading(input, txs, today) : null;
  set(
    "new_baby",
    baby?.value ?? false,
    baby?.source ?? "guessed",
    baby?.what ?? "baby-goods payments",
    baby?.matches ?? 0,
  );
  const student = studentReading(txs);
  // Paid by a university with nothing else saying school: a student or its staff, which only they
  // can say (a graduate assistant buys nothing on campus). Left unknown, so Jane asks.
  const paidByUniversity = txs.some(
    (t) =>
      t.amountCents < 0 &&
      (t.pfc ?? "").startsWith("INCOME") &&
      UNIVERSITY_PAY.test(t.description.toUpperCase()),
  );
  // How they said they're enrolled (suggest-taxes) settles it: at least half time is a student,
  // and "not in school" is no student unless the data already shows one (tuition, the bookstore).
  const enrolled = b.input.told.enrollment;
  if (enrolled === "undergrad" || enrolled === "grad")
    set("is_student", true, "told", "how you're enrolled", 0);
  else if (enrolled === "not_enrolled" && student.value !== true)
    set("is_student", false, "told", "how you're enrolled", 0);
  else if (student.value === false && paidByUniversity) unknown("is_student");
  else set("is_student", student.value, student.source, student.what, student.matches);
  const salaried = facts.income_pattern.value === "salary";
  const work = commuteReading(txs, months, salaried);
  if (work) set("work_style", work.value, work.source, work.what, work.matches);
  else unknown("work_style");
  const trips = travelReading(txs);
  set("travels_often", trips.value, trips.source, trips.what, trips.matches);
  const gym = fitnessReading(txs);
  set("goes_to_gym", gym.value, gym.source, gym.what, gym.matches);
  const eating = eatingReading(txs);
  if (eating) set("eating_style", eating.value, eating.source, eating.what, eating.matches);
  else unknown("eating_style");
  const gig = sideGigReading(txs, salaried);
  set("side_gig", gig.value, gig.source, gig.what, gig.matches);
  const health = healthCostReading(txs, monthsForRate(txs, b.input.today));
  set("health_costs", health.value, health.source, health.what, health.matches);
  const moved = lifeEventGuesses(detectionInputOf(input, txs)).find((g) => g.kind === "moving");
  set(
    "moved_recently",
    moved !== undefined,
    moved ? "seen" : "guessed",
    "moving signs",
    moved?.signals.length ?? 0,
  );
}

// Debts.
function debtFacts(b: Builder, { monthlyIncome }: { monthlyIncome: number }) {
  const { txs, count, set, unknown } = b;
  const { today, accounts } = b.input;
  const cardIds = new Set(accounts.filter((a) => a.type === "credit").map((a) => a.id));
  // A card whose statement gave no balance has a stand-in 0 (balanceKnown false): it is not $0 owed.
  const knownCards = accounts.filter((a) => cardIds.has(a.id) && a.balanceKnown !== false);
  const cardDebt = knownCards.reduce((s, a) => s + Math.max(0, a.balanceCents), 0);
  // With no card linked the data can't say what's owed on cards (QA: "Credit card debt = $0,
  // 63% sure, based on no cards linked"); nor can it with cards whose balances aren't known.
  if (knownCards.length > 0)
    set("card_debt_cents", cardDebt, "seen", "cards linked", knownCards.length);
  else unknown("card_debt_cents");
  // What each card asks a month: its reported minimum, else the estimate off its balance.
  const minimumOf = new Map(
    b.input.liabilities
      .filter((l) => typeof l.minimumCents === "number")
      .map((l) => [l.accountId, l.minimumCents as number]),
  );
  // A reported minimum counts even when the balance isn't known; the estimate needs a balance.
  const cardPayments = accounts
    .filter((a) => cardIds.has(a.id))
    .reduce((s, a) => {
      const minimum = minimumOf.get(a.id);
      if (minimum !== undefined) return s + minimum;
      return a.balanceKnown === false
        ? s
        : s + Math.round(Math.max(0, a.balanceCents) * FIT_CARD_PAYMENT_SHARE);
    }, 0);
  const payday = count(
    (t) => t.pfc === "LOAN_PAYMENTS_CASH_ADVANCES" || t.pfc === "LOAN_PAYMENTS_EWA",
  );
  set("has_payday_loan", payday > 0, "seen", "cash-advance repayments", payday);
  const paydayRepaid = txs
    .filter(
      (t) =>
        (t.pfc === "LOAN_PAYMENTS_CASH_ADVANCES" || t.pfc === "LOAN_PAYMENTS_EWA") &&
        t.amountCents > 0,
    )
    .reduce((s, t) => s + t.amountCents, 0);
  // Debt payments against income, by step 229's rule (src/config/debt-trouble.ts): every loan
  // payment seen in the last three months (a card's is its minimum, not a statement paid in
  // full) at or above TROUBLE_PAYMENT_SHARE of take-home.
  const since = addDays(today, -TROUBLE_PAYMENT_DAYS);
  const loanPaid = txs
    .filter(
      (t) =>
        (t.pfc ?? "").startsWith("LOAN_PAYMENTS_") &&
        t.pfc !== "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" &&
        t.amountCents > 0 &&
        t.date > since,
    )
    .reduce((s, t) => s + t.amountCents, 0);
  const debtPayments = Math.round((loanPaid * 30) / TROUBLE_PAYMENT_DAYS) + cardPayments;
  const liquid = accounts
    .filter((a) => a.type === "depository")
    .reduce((s, a) => s + Math.max(0, a.balanceCents), 0);
  // Debt trouble rests on the debts themselves (loans QA): payday loans, card balances against
  // income, debt payments against income, by the one judgement /loans/help makes too
  // (troubleReason). Overdraft and late fees are a spending finding (bank_fees, late_fees), not
  // debt trouble by themselves. The evidence is the signal that decided it, counted once.
  const reason = troubleReason({
    monthlyIncomeCents: monthlyIncome,
    cardDebtCents: cardDebt,
    paydayRepayments: payday,
    paydayRepaidCents: paydayRepaid,
    debtPaymentsCents: debtPayments,
    cashCents: liquid,
    moneyLeftCents: moneyLeftOver(
      txs,
      accounts.filter((a) => a.type === "depository").map((a) => a.id),
      addDays(today, -TROUBLE_MONEY_LEFT_DAYS),
    ),
  });
  const troubleSignal =
    reason === "payday_cycle"
      ? { what: "cash-advance repayments", n: payday }
      : reason === "card_debt"
        ? { what: "months of income owed on cards", n: TROUBLE_DEBT_MONTHS }
        : reason === "payments"
          ? {
              what: "months of debt payments over 40% of income, without the cash to carry them",
              n: 3,
            }
          : { what: "debt signals", n: 0 };
  set("debt_trouble", reason !== null, "seen", troubleSignal.what, troubleSignal.n);
}

// Accounts and cover.
function accountFacts(b: Builder) {
  const { txs, count, set, unknown } = b;
  const { accounts } = b.input;
  const has = (subtype: string) => accounts.some((a) => a.subtype === subtype);
  set(
    "has_401k",
    has("401k"),
    "seen",
    "retirement accounts",
    accounts.filter((a) => a.subtype === "401k").length,
  );
  // An HSA isn't always linked: money going into one by name says there is one (debugger 11-05:
  // "You have an HSA: no, 81% sure" beside $300 a month to HealthEquity).
  const hsaDeposits = txs.filter((t) => t.amountCents > 0 && HSA_DEPOSIT.test(t.description));
  if (has("hsa") || hsaDeposits.length === 0) {
    set("has_hsa", has("hsa"), "seen", "HSAs", accounts.filter((a) => a.subtype === "hsa").length);
  } else {
    set("has_hsa", true, "seen", "HSA deposits", hsaDeposits.length);
  }
  // Spec step 270: the county, as the property tax payee names it ("HARRIS COUNTY TAX ...").
  const county = countyFromPayments(txs);
  if (county)
    set(
      "county",
      county,
      "seen",
      "property tax payments naming it",
      count((t) => t.amountCents > 0 && countyOf(t.description) === county),
    );
  else unknown("county");
  set(
    "has_stock_plan",
    has("stock plan"),
    "seen",
    "stock plans",
    accounts.filter((a) => a.subtype === "stock plan").length,
  );
  // The cover's words, or a known insurer of that kind (src/config/found-policies.ts): State
  // Farm's "STATE FARM RO 27 SFPP" is car cover (debugger 11-01: a driver paying it was told
  // "Check your car is insured").
  const insurerOf = (t: ProfileTx) => {
    const key = normalizeMerchant(t.description)?.key;
    return key ? insurerKind(key) : null;
  };
  const cover = (pattern: RegExp, kinds: readonly PolicyKind[]) =>
    count((t) => {
      if (t.pfc !== "GENERAL_SERVICES_INSURANCE" && t.pfc !== "MEDICAL_OTHER_MEDICAL") return false;
      const insurer = insurerOf(t);
      return pattern.test(t.description) || (insurer !== null && kinds.includes(insurer));
    });
  for (const [key, pattern, kinds, what] of [
    // Whole words, and "AUTOPAY" isn't car cover (debugger 11-01: a life premium's "AUTOPAY"). An
    // insurer counts by what its line says it is: "GEICO RENTERS" isn't (debugger 11-04).
    ["insurance_auto", /\bAUTO(?![ -]?PAY)\b/i, ["auto"], "car-cover charges"],
    [
      "insurance_home",
      /\b(?:HOME|HOMEOWNERS|RENTERS)\b/i,
      ["home", "renters"],
      "home-cover charges",
    ],
    ["insurance_life", /\b(?:LIFE|TERM)\b/i, ["life"], "life-cover charges"],
    [
      "insurance_health",
      /\b(?:HEALTHCARE|MARKETPLACE|BLUE CROSS|AETNA|COBRA)\b/i,
      ["health"],
      "health-cover charges",
    ],
    ["insurance_medigap", /\b(?:MEDIGAP|SUPPLEMENT|MEDICARE)\b/i, [], "Medicare cover charges"],
  ] as const) {
    const n = cover(pattern, kinds);
    // Premiums are mostly paid from a bank account: with none on file, no charge means nothing yet
    // (debugger 11-04: a card's only file read "Urgent: check your car is insured").
    const noBank = accounts.length > 0 && !accounts.some((a) => a.type === "depository");
    if (n === 0 && noBank) unknown(key);
    else set(key, n > 0, "seen", what, n);
  }
}

// Told: age and risk.
function toldFacts(b: Builder) {
  const { set, unknown } = b;
  const { told } = b.input;
  // Told-only facts: not in the data, so unknown until the person says (steps 253 and 257).
  for (const key of [
    "age",
    "age_band",
    "risk",
    "employer_match",
    "filing_status",
    "business_structure",
    "hardship_reason",
    "inherited_ira_death_year",
    "inherited_from_spouse",
    "marketplace_aptc_monthly",
    "marketplace_benchmark_monthly",
    "claimed_as_dependent",
    "spouse_itemizes",
    "lived_with_spouse",
    "enrollment",
    "college_year",
    "aotc_years",
    "ssn_valid_for_work",
    "tax_residency",
    "school_deposit",
    "owed_tax_last_year",
    "age_25_plus",
    "app_income",
    "pays_school_bill",
  ] as const) {
    if (told[key] === undefined) unknown(key);
    else set(key, told[key], "told", "answers", 0);
  }
  // The state: what they told, else their tax profile's, else where most of their purchases are.
  const { state } = b.input;
  const shops = stateOfPayments(b.txs);
  if (told.home_state === undefined && state)
    set("home_state", state, "told", "your tax profile", 0);
  else if (told.home_state === undefined && shops)
    set("home_state", shops.code, "seen", "purchases in that state", shops.matches);
  else unknown("home_state");
}

// Life stage.
function lifeStageFact(
  b: Builder,
  {
    pattern,
    hasChildren,
    monthlyIncome,
    mortgageLiab,
  }: {
    pattern: IncomePattern;
    hasChildren: boolean;
    monthlyIncome: number;
    mortgageLiab: ProfileInput["liabilities"][number] | undefined;
  },
) {
  const { facts, set } = b;
  const { today, accounts, told } = b.input;
  const invested = accounts
    .filter((a) => a.type === "investment")
    .reduce((s, a) => s + a.balanceCents, 0);
  const payoffYears = mortgageLiab?.payoffDate ? yearsUntil(today, mortgageLiab.payoffDate) : null;
  // An exact age wins; otherwise the band they picked.
  const band = typeof told.age_band === "string" ? AGE_BAND_FROM[told.age_band] : undefined;
  const age = typeof told.age === "number" ? told.age : (band ?? null);
  let stage: "starting" | "raising" | "peak" | "approaching" | "retired";
  let stageMatches = 1;
  if (age !== null) {
    stage =
      age >= TOLD_AGE_RETIRED_FROM && pattern === "pension"
        ? "retired"
        : age >= TOLD_AGE_APPROACHING_FROM
          ? "approaching"
          : age < TOLD_AGE_STARTING_BELOW
            ? "starting"
            : hasChildren
              ? "raising"
              : "peak";
  } else if (pattern === "pension") stage = "retired";
  else if (
    invested >= APPROACHING_ASSETS_CENTS &&
    payoffYears !== null &&
    payoffYears <= APPROACHING_PAYOFF_YEARS
  )
    stage = "approaching";
  else if (hasChildren) stage = "raising";
  else if (
    pattern === "salary" &&
    monthlyIncome <= STARTING_MAX_INCOME_CENTS &&
    invested <= STARTING_MAX_SAVED_CENTS &&
    facts.housing.value !== "own"
  )
    stage = "starting";
  else stage = "peak";
  stageMatches = Math.max(
    1,
    Math.min(3, [pattern !== "unknown", hasChildren, invested > 0].filter(Boolean).length),
  );
  set("life_stage", stage, age !== null ? "seen" : "guessed", "signals", stageMatches);
}

export function buildProfile(input: ProfileInput): Profile {
  const { today, told } = input;
  const txs = inYear(input.transactions, today);
  const months = monthsOfData(txs, today);
  const count = (f: (t: ProfileTx) => boolean) => txs.filter(f).length;
  const facts = {} as Record<FactKey, Fact>;
  const set = (key: FactKey, value: FactValue, source: Source, what: string, matches: number) => {
    const text = told[key];
    if (text !== undefined) {
      facts[key] = {
        key,
        label: factSpec(key)!.label,
        value: text,
        source: "told",
        confidence: confidenceOf("told", { months, matches: 0 }),
        evidence: evidenceText("told", { months, matches: 0 }, what),
      };
      return;
    }
    facts[key] = {
      key,
      label: factSpec(key)!.label,
      value,
      source,
      confidence: confidenceOf(source, { months, matches }),
      evidence: evidenceText(source, { months, matches }, what),
    };
  };
  // A fact the data can't show and the person hasn't told: not in the profile.
  const unknown = (key: FactKey) => {
    const text = told[key];
    facts[key] = {
      key,
      label: factSpec(key)!.label,
      value: text ?? null,
      source: text === undefined ? "guessed" : "told",
      confidence: text === undefined ? 0 : confidenceOf("told", { months, matches: 0 }),
      evidence: text === undefined ? "not known yet" : "you told me",
    };
  };

  const b: Builder = { input, txs, months, facts, count, set, unknown };
  const {
    income,
    salary,
    earners,
    pattern,
    monthlyIncome: detectedIncome,
    paySchedules,
  } = incomeFacts(b);
  // The income the person sees (what they told, which wins) is the one debt and life stage are
  // judged on, not the detected one beside it.
  const shown = facts.monthly_income.value;
  const monthlyIncome = typeof shown === "number" ? shown : detectedIncome;
  const { hasChildren, mortgageLiab } = householdFacts(b, { income, salary, earners });
  lifeFacts(b);
  debtFacts(b, { monthlyIncome });
  accountFacts(b);
  toldFacts(b);
  lifeStageFact(b, { pattern, hasChildren, monthlyIncome, mortgageLiab });

  // Keep every key present, in the declared order.
  const ordered = {} as Record<FactKey, Fact>;
  for (const spec of FACT_SPECS) ordered[spec.key] = facts[spec.key];
  return {
    facts: ordered,
    today,
    months,
    rateMonths: Math.max(1, monthsForRate(txs, today)),
    ...(paySchedules.length > 0 ? { paySchedules } : {}),
  };
}

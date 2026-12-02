import { cardPaymentNameFromWords } from "@/categorize/card-payments";
import { BNPL_AMOUNT_TOLERANCE_CENTS, BNPL_PAY_IN_4_STEP_DAYS } from "@/config/debt";
import { bnplPlans, bnplProviderOf } from "@/insights/bnpl";
import {
  BALANCE_ROLL_MAX_DAYS,
  FORECAST_DAYS,
  FORECAST_SUBTYPES,
  NOT_BILL_CATEGORIES,
  NOT_BILL_HABIT_FREQUENCIES,
  NOT_BILL_HABIT_PRIMARIES,
  OWN_ACCOUNT_TRANSFERS,
  PLAID_STREAM_MIN_CHARGES,
  UNEVEN_PAY_LOOKBACK_DAYS,
  UNEVEN_PAY_MIN_DEPOSITS,
  UNEVEN_PAY_MIN_MONTHLY_CENTS,
  UNEVEN_PAY_NOT_PAY,
  UNEVEN_PAY_STEADY_GAP_DAYS,
} from "@/config/detection";
import { irregularCosts } from "@/insights/irregular";
import { expectedDates } from "./expected-dates";
import { expectedPaydays, isPaycheck, nextPayday } from "./paydays";
import {
  buildStreams,
  detectRecurring,
  fromPlaidStream,
  isSubscriptionBox,
  merchantOf,
  type Stream,
} from "./streams";
import type { DetectionAccount, DetectionInput, DetectionTransaction } from "./types";
import { addMonths } from "@/lib/dates";
import type { Frequency } from "@/config/detection";
import { addDays, daysBetween, monthsBetweenLines } from "./units";

// Upcoming bills and income, and a day-by-day balance forecast for checking accounts.
// Pure: built from the same recurring streams the detection rules use.

export type Expected = {
  merchant: string;
  date: string;
  amountCents: number;
  accountId: string | null;
  // A payment to a card, named for its card (see billName).
  cardPayment?: true;
  // The stream it is expected from (its key, account, frequency and amount: two plans with one name differ), and true when that stream comes once a
  // month or less often: billsNextMonth counts such a bill once in a month.
  stream?: string;
  monthly?: true;
  // A regular move out that isn't a bill (to savings, or by Zelle before Jane knows it's rent):
  // the forecast and safe to spend take it out of checking, "Coming up" doesn't list it.
  transfer?: true;
  // A rare bill: its monthly slice of the set-aside, which safe to spend stops counting once it
  // takes the whole bill.
  setAsideCents?: number;
};

export type AccountForecast = {
  accountId: string;
  accountName: string;
  // The balance known, and its day: today's, or an uploaded statement's closing balance.
  startCents: number;
  startOn: string;
  // The day of a balance too old to walk forward; null when it is today's or walked to today.
  staleFrom: string | null;
  // The balance walked forward to today (what was due since startOn counted): what every page
  // calls today's balance (review 10-31: the chat and the area pages said the statement's).
  todayCents: number;
  lowest: { date: string; balanceCents: number };
  bills: Expected[];
  income: Expected[];
  // Regular moves in from the person's own accounts (a monthly Venmo cash-out), not income.
  transfersIn: Expected[];
  // End-of-day balance for each day, today first.
  days: { date: string; balanceCents: number }[];
};

// The frequencies that come once a month or less often.
const MONTHLY_OR_LESS: readonly Frequency[] = ["MONTHLY", "QUARTERLY", "SEMIANNUALLY", "ANNUALLY"];

export { addDays, expectedDates };

function expand(streams: Stream[], asOf: string, until: string): Expected[] {
  return streams
    .filter((s) => s.active)
    .flatMap((s) =>
      expectedDates(s, asOf, until).map((date) => ({
        merchant: s.merchant,
        date,
        amountCents: s.lastAmountCents,
        accountId: s.accountId,
        // Which stream it comes from, and whether it comes once a month or less often (billsNextMonth).
        stream: `${s.key}|${s.accountId ?? ""}|${s.frequency ?? ""}|${s.lastAmountCents}`,
        ...(s.frequency !== null &&
          MONTHLY_OR_LESS.includes(s.frequency) && { monthly: true as const }),
        ...(s.pfcDetailed === "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT" && {
          cardPayment: true as const,
        }),
      })),
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.merchant.localeCompare(b.merchant));
}

// Recurring income (inflows Plaid or our categorizer call INCOME), as positive amounts.
export function incomeStreams(input: DetectionInput): Stream[] {
  const byPlaidId = new Map(
    input.transactions.flatMap((t) => (t.plaidTransactionId ? [[t.plaidTransactionId, t]] : [])),
  );
  const plaid = input.recurringStreams
    .filter(
      (s) =>
        s.averageAmountCents < 0 &&
        s.pfcPrimary === "INCOME" &&
        s.transactionIds.length >= PLAID_STREAM_MIN_CHARGES,
    )
    .map((s) =>
      fromPlaidStream(
        { ...s, lastAmountCents: -s.lastAmountCents, averageAmountCents: -s.averageAmountCents },
        byPlaidId,
        input.asOf,
      ),
    );
  const covered = new Set(input.recurringStreams.map((s) => s.accountId));
  const flipped: DetectionTransaction[] = input.transactions
    .filter((t) => t.amountCents < 0 && t.pfcPrimary === "INCOME" && !covered.has(t.accountId))
    .map((t) => ({ ...t, amountCents: -t.amountCents }));
  return [...plaid, ...detectRecurring({ ...input, transactions: flipped })];
}

// About what comes in a month into this account, when it's pay with no schedule to forecast: a
// freelancer's payouts have no next date, so the forecast counts none of them (debugger 11-02).
// Null with a payday expected, or without enough pay. Interest and dividends aren't pay.
// The account's newest line on or before today: where its uneven pay is counted back from, so with no
// new data its month holds still (debug 2, sweep 13).
const newestLine = (input: DetectionInput, accountId: string) =>
  input.transactions
    .filter((t) => t.accountId === accountId && t.date <= input.asOf)
    .reduce((day, t) => (t.date > day ? t.date : day), "") || input.asOf;

// With a payday on the calendar somewhere, a paycheck among these isn't pay with no schedule: a
// salary that moved to another account, or a job that ended, isn't coming here again.
function unevenDeposits(input: DetectionInput, accountId: string) {
  const newest = newestLine(input, accountId);
  const since = addDays(newest, -UNEVEN_PAY_LOOKBACK_DAYS);
  const scheduled = nextPayday(input, FORECAST_DAYS) !== null;
  return input.transactions.filter(
    (t) =>
      t.accountId === accountId &&
      !(scheduled && isPaycheck(t)) &&
      t.amountCents < 0 &&
      t.pfcPrimary === "INCOME" &&
      !UNEVEN_PAY_NOT_PAY.includes(t.pfcDetailed ?? "") &&
      t.date > since &&
      t.date <= newest,
  );
}

// The months of this account's rows, up to the lookback and at least one: a month of history is a
// month's pay, not a third of three months' (debugger 11-18: two $1,100 paychecks in the month a
// new account had read "about $733 a month"). Between its lines, as the profile's month is
// (monthsBetweenLines), never to today.
function monthsSeen(input: DetectionInput, accountId: string): number {
  const newest = newestLine(input, accountId);
  const since = addDays(newest, 1 - UNEVEN_PAY_LOOKBACK_DAYS);
  const first = input.transactions
    .filter((t) => t.accountId === accountId)
    .reduce((day, t) => (t.date < day ? t.date : day), newest);
  return monthsBetweenLines(first > since ? first : since, newest);
}

// The months that figure is a month of, as Home says it: the lookback, or the account's history
// when that's shorter (debug 3, 11-21: Home's "about this a month" beside the chat's year-long month
// for a freelancer, $8,461.89 against $5,868.06, two windows with neither said).
export const unevenPayMonths = monthsSeen;

// A payday on the calendar into one of these accounts. Pay into another account is nothing these
// can count on, so it says nothing about their pay.
const paydayInto = (input: DetectionInput, accountIds: readonly string[]) =>
  expectedPaydays(input, addDays(input.asOf, FORECAST_DAYS)).some((p) =>
    p.shares.some((s) => s.amountCents > 0 && accountIds.includes(s.accountId)),
  );

// About what comes in a month into an account with no payday to count on. `asked`: the accounts
// looked at together, when more than this one (a payday into any of them is pay to count on).
export function unevenPay(
  input: DetectionInput,
  accountId: string,
  asked: readonly string[] = [accountId],
): number | null {
  if (paydayInto(input, asked)) return null;
  // Data this old expects no payday because it's old, not because the pay is uneven.
  const account = input.accounts.find((a) => a.id === accountId);
  if (account && staleBalanceFrom(account, input.asOf)) return null;
  const pay = unevenDeposits(input, accountId);
  const monthly = Math.round(
    pay.reduce((sum, t) => sum - t.amountCents, 0) / monthsSeen(input, accountId),
  );
  return pay.length >= UNEVEN_PAY_MIN_DEPOSITS && monthly >= UNEVEN_PAY_MIN_MONTHLY_CENTS
    ? monthly
    : null;
}

// Beside a payday: about what else comes in a month with no date to count on, like cash and tips
// (debugger 11-05: a bartender's small paychecks were on the calendar, so nothing was said of the cash
// that's most of what they live on). Not in the forecast; said beside it. Null when there's no payday
// (that's unevenPay), or not enough of it.
export function otherMoneyIn(input: DetectionInput, accountId: string): number | null {
  if (!nextPayday(input, FORECAST_DAYS)) return null;
  const account = input.accounts.find((a) => a.id === accountId);
  if (account && staleBalanceFrom(account, input.asOf)) return null;
  const counted = new Set(
    incomeStreams(input).flatMap((s) =>
      s.charges.map((c) => `${c.date}:${Math.abs(c.amountCents)}`),
    ),
  );
  const other = unevenDeposits(input, accountId).filter(
    (t) => !isPaycheck(t) && !counted.has(`${t.date}:${Math.abs(t.amountCents)}`),
  );
  const monthly = Math.round(
    other.reduce((sum, t) => sum - t.amountCents, 0) / monthsSeen(input, accountId),
  );
  return other.length >= UNEVEN_PAY_MIN_DEPOSITS && monthly >= UNEVEN_PAY_MIN_MONTHLY_CENTS
    ? monthly
    : null;
}

// The day by when uneven pay into these accounts is likely to have come again, when it comes often
// enough to count on (a gig driver's payouts); null otherwise, or when a payday into one of them is
// on the calendar (CodeRabbit sweep, open 46: a paycheck into savings hid the cutoff for checking,
// and an overdraft was reported that the next payout would have covered).
export function nextUnevenPayBy(
  input: DetectionInput,
  accountIds: readonly string[],
): string | null {
  if (!accountIds.some((id) => unevenPay(input, id, accountIds) !== null)) return null;
  const days = new Set(accountIds.flatMap((id) => unevenDeposits(input, id).map((t) => t.date)));
  const gap = Math.ceil(UNEVEN_PAY_LOOKBACK_DAYS / days.size);
  return gap <= UNEVEN_PAY_STEADY_GAP_DAYS ? addDays(input.asOf, gap) : null;
}

// Money expected in from today through `until`: paychecks on their pay schedules (spec
// step 182, src/detection/paydays.ts), and other regular deposits such as interest from
// their streams.
export function expectedIncome(input: DetectionInput, until: string): Expected[] {
  // Pay split between accounts lands in each as it split (a share to savings isn't in checking).
  const paychecks = expectedPaydays(input, until).flatMap((p) =>
    p.shares.map((share) => ({
      merchant: p.employer,
      date: p.date,
      amountCents: share.amountCents,
      accountId: share.accountId,
    })),
  );
  const payroll = (s: Stream) =>
    s.charges.some((c) => isPaycheck({ ...c, amountCents: -Math.abs(c.amountCents) }));
  const other = expand(
    incomeStreams(input).filter((s) => !payroll(s)),
    input.asOf,
    until,
  );
  return [...paychecks, ...other].sort(
    (a, b) => a.date.localeCompare(b.date) || a.merchant.localeCompare(b.merchant),
  );
}

// Books QA: card interest isn't a bill (the card's own payment covers it), and a card payment
// the bank names "... thank you" reads as what it is. Shared with the recurring charges.
export const isBillStream = (s: Stream) => !NOT_BILL_CATEGORIES.includes(s.pfcDetailed ?? "");
// A card payment reads as one whatever the card company calls it ("CHASE CREDIT CRD AUTOPAY",
// "AMEX EPAYMENT"), now that usage bills and card payments are found by their timing (accuracy
// bench), and is named for its card ("Chase Freedom payment"), not "Credit card payment"
// (overnight beta list): the card it's on, else the card of the company the payment names, else
// "Chase card payment", else the plain name (a lone card isn't assumed: the payment may be to
// one Jane hasn't seen).
export function billName(s: Stream, accounts: readonly DetectionAccount[] = []): string {
  if (s.pfcDetailed !== "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT") return s.merchant;
  const own = accounts.find((a) => a.type === "credit" && a.id === s.accountId);
  if (own) return `${own.name} payment`;
  return cardPaymentNameFromWords(`${s.charges[0]?.description ?? ""} ${s.merchant}`, accounts);
}

// Money the person moves to their own savings or investments on a schedule: never a bill
// (messy-bank QA: "Online Transfer To Sav" was listed as a $500 bill), though the forecast
// still takes it out of checking.
const isOwnTransfer = (s: Stream) => OWN_ACCOUNT_TRANSFERS.includes(s.pfcDetailed ?? "");

// `kinds`: which transfer categories (all of OWN_ACCOUNT_TRANSFERS by default).
export function scheduledTransfers(
  input: DetectionInput,
  days: number,
  kinds: readonly string[] = OWN_ACCOUNT_TRANSFERS,
): Expected[] {
  return expand(
    buildStreams(input).filter((s) => isOwnTransfer(s) && kinds.includes(s.pfcDetailed ?? "")),
    input.asOf,
    addDays(input.asOf, days),
  ).map((t) => ({ ...t, transfer: true as const }));
}

// The other way: money that comes in from the person's own accounts on a schedule (roommates'
// rent shares cashed out of Venmo every month). Moves out were in the forecast and moves in
// weren't, so a student's checking "could drop to -$2,718.80" and stayed there (debugger 10-30).
// Only regular ones: a one-off top-up from savings isn't expected again.
export function scheduledTransfersIn(input: DetectionInput, days: number): Expected[] {
  const flipped: DetectionTransaction[] = input.transactions
    .filter((t) => t.amountCents < 0 && t.pfcPrimary === "TRANSFER_IN")
    .map((t) => ({ ...t, amountCents: -t.amountCents }));
  // A paycheck the bank tags as a transfer in is already expected on its payday: never twice
  // (review 10-30: "ACME CORP PAYROLL" tagged a transfer in read +$6,200 for +$3,200).
  const payroll = (s: Stream) =>
    s.charges.some((c) => isPaycheck({ ...c, amountCents: -Math.abs(c.amountCents) }));
  return expand(
    detectRecurring({ ...input, transactions: flipped }).filter((s) => !payroll(s)),
    input.asOf,
    addDays(input.asOf, days),
  );
}

const isHabit = (s: Stream) =>
  !isSubscriptionBox(s) &&
  NOT_BILL_HABIT_PRIMARIES.includes(s.pfcPrimary ?? "") &&
  s.frequency !== null &&
  NOT_BILL_HABIT_FREQUENCIES.includes(s.frequency);

// What "Coming up" lists: bills, not moves to one's own accounts or a weekly habit.
export const isComingUp = (s: Stream) => isBillStream(s) && !isOwnTransfer(s) && !isHabit(s);

// A buy now, pay later plan ends (debugger 10-30: a Klarna Pay in 4 that had made its four
// payments was still "coming up" on Nov 11 and Nov 25). Payments to Affirm, Klarna or Afterpay
// are expected only while src/insights/bnpl.ts finds their plan running, and a Pay in 4's only
// as many times as it has payments left. Only a Pay in 4's cadence, every two weeks: a monthly
// plan's end isn't in its payments, and a quarterly "AFFIRM HEALTH" bill is no plan (review
// 10-31). Null: not a plan's payments, or no known end.
function bnplPaymentsLeft(input: DetectionInput): (s: Stream) => number | null {
  const plans = bnplPlans(input.transactions, input.asOf);
  return (s) => {
    if (s.frequency !== "BIWEEKLY") return null;
    const last = s.charges.at(-1);
    const provider = last ? bnplProviderOf(last) : null;
    if (!provider) return null;
    const plan = plans.find(
      (p) =>
        p.provider === provider.key &&
        Math.abs(p.paymentCents - s.lastAmountCents) <= BNPL_AMOUNT_TOLERANCE_CENTS,
    );
    return plan ? plan.paymentsLeft : 0;
  };
}

// `remindedElsewhere`: payment categories whose due date the bank reports, left out.
export function upcomingBills(
  input: DetectionInput,
  days: number,
  remindedElsewhere: ReadonlySet<string> = new Set(),
): Expected[] {
  const left = bnplPaymentsLeft(input);
  const until = addDays(input.asOf, days);
  const streams = buildStreams(input);
  return [
    ...streams
      .filter(isComingUp)
      .filter((s) => !remindedElsewhere.has(s.pfcDetailed ?? ""))
      .flatMap((s) => {
        const rows = expand([{ ...s, merchant: billName(s, input.accounts) }], input.asOf, until);
        const n = left(s);
        return n === null ? rows : rows.slice(0, n);
      }),
    ...newPayIn4(input, streams, until),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.merchant.localeCompare(b.merchant));
}

// A Pay in 4 with one or two payments made has no stream yet, so nothing above expects it; its
// payments left follow its own schedule, every two weeks (debugger 10-31).
function newPayIn4(input: DetectionInput, streams: Stream[], until: string): Expected[] {
  return bnplPlans(input.transactions, input.asOf).flatMap((plan) => {
    if (plan.kind !== "pay_in_4" || !plan.nextDate || !plan.paymentsLeft) return [];
    const same = (cents: number) =>
      Math.abs(cents - plan.paymentCents) <= BNPL_AMOUNT_TOLERANCE_CENTS;
    // Any of a stream's payments, not only its latest (review 10-31: a stream at $32.60 beside
    // a $32.49 plan expected the same day twice).
    // Only a stream still running: an inactive one expects nothing, so it can't stand in for the plan.
    const covered = streams.some(
      (s) =>
        s.active &&
        s.charges.some((c) => bnplProviderOf(c)?.key === plan.provider && same(c.amountCents)),
    );
    if (covered) return [];
    const paid = input.transactions
      .filter(
        (t) => t.amountCents > 0 && bnplProviderOf(t)?.key === plan.provider && same(t.amountCents),
      )
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    return (
      Array.from({ length: plan.paymentsLeft }, (_, i) =>
        addDays(plan.nextDate!, BNPL_PAY_IN_4_STEP_DAYS * i),
      )
        // A payment a day or two late (the plan is still running) is expected today.
        .map((date) => (date < input.asOf ? input.asOf : date))
        .filter((date) => date <= until)
        .map((date) => ({
          merchant: plan.providerName,
          date,
          amountCents: plan.paymentCents,
          accountId: paid?.accountId ?? null,
        }))
    );
  });
}

// The day a balance is from, when the forecast should walk it forward to today: an uploaded
// statement's closing day, up to BALANCE_ROLL_MAX_DAYS back. Otherwise today.
export function balanceDay(account: DetectionAccount, asOf: string): string {
  const day = account.balanceAsOf;
  return day && day < asOf && daysBetween(day, asOf) <= BALANCE_ROLL_MAX_DAYS ? day : asOf;
}

// The day of a balance too old to walk forward: it says what the account held then, not today
// (debugger 11-02: "$5,105 today" from a statement that ended 66 days ago). Null otherwise.
export function staleBalanceFrom(account: DetectionAccount, asOf: string): string | null {
  const day = account.balanceAsOf;
  return day && day < asOf && balanceDay(account, asOf) === asOf ? day : null;
}

// What came in and went out of one account after `from` and before `to`, as expected from the
// person's history (paychecks, bills, regular moves), for a balance from an earlier day
// (debugger 10-31: a statement ending Oct 28 left out the Oct 30 paycheck, so the forecast said
// "could drop to -$622.87" where it was about -$10).
export function expectedBetween(
  input: DetectionInput,
  accountId: string,
  from: string,
  to: string,
): number {
  if (from >= to) return 0;
  const then = { ...input, asOf: addDays(from, 1) };
  const days = daysBetween(then.asOf, to) - 1;
  if (days < 0) return 0;
  const inGap = (rows: Expected[]) =>
    rows
      .filter((r) => r.accountId === accountId && r.date > from && r.date < to)
      .reduce((s, r) => s + r.amountCents, 0);
  return (
    inGap(expectedIncome(then, addDays(then.asOf, days))) +
    inGap(scheduledTransfersIn(then, days)) -
    inGap(comingUpBills(then, days)) -
    inGap(scheduledTransfers(then, days))
  );
}

// A bill that comes twice a year or less: too few charges for the recurring check, but known to the
// set-aside (src/insights/irregular.ts). It leaves the account all the same, so it's in the balance
// and on what's coming up (debugger 11-02: a $2,210.50 property tax 12 days off was on neither).
// Not in upcomingBills: the bench and the recurring checks read that.
export function irregularDue(input: DetectionInput, days: number): Expected[] {
  const until = addDays(input.asOf, days);
  return irregularCosts(input)
    .items.filter((i) => i.kind === "bill" && i.nextDate >= input.asOf && i.nextDate <= until)
    .map((i) => {
      const last = input.transactions
        .filter((t) => `merchant:${merchantOf(t)?.key}` === i.key)
        .reduce<DetectionTransaction | null>((a, t) => (!a || t.date > a.date ? t : a), null);
      return {
        merchant: i.name,
        date: i.nextDate,
        amountCents: i.nextAmountCents,
        accountId: last?.accountId ?? null,
        setAsideCents: i.monthlyCents,
      };
    });
}

// What's coming up on the pages that list bills: the regular ones and the rare ones.
export function comingUpBills(input: DetectionInput, days: number): Expected[] {
  const regular = upcomingBills(input, days);
  const rare = irregularDue(input, days).filter(
    (r) => !regular.some((b) => b.merchant === r.merchant && b.date === r.date),
  );
  return [...regular, ...rare].sort(
    (a, b) => a.date.localeCompare(b.date) || a.merchant.localeCompare(b.merchant),
  );
}

// The last day of the month ahead, included: the same day next month, or the last day of a shorter next month
// (Dec 1 runs to Jan 1, Jan 31 to Feb 28 or 29).
export function monthAheadEnd(asOf: string): string {
  return addMonths(asOf, 1);
}

// What Coming up (/bills) lists for the next month, and the low balance card and the chat count: each regular bill
// as many times as it falls from today through the same day next month, both days included, with one rule so a
// bill is never counted for two months:
// - a bill that comes once a month or less often (monthly, quarterly, yearly) counts once, at its first date: paid
//   today, its next one (a rent paid on Dec 1 counts on Jan 1); due today and not yet paid, today's (Jan 1's is the
//   next month's); due on the 31st, the 31st or the last day of the short month, never both;
// - a bill that comes more often (weekly, every two weeks, twice a month) counts every time it falls, except that
//   one falling on both ends of the month (today and the same day next month) counts once.
// Done per stream, so two plans with one name never hide each other; rows with no stream (a rare bill, a pay in
// four) are one date each and stay as they are. The forecast's balance line keeps its own FORECAST_DAYS.
export function billsNextMonth(input: DetectionInput): Expected[] {
  const end = monthAheadEnd(input.asOf);
  const rows = comingUpBills(input, FORECAST_DAYS).filter((b) => b.date <= end);
  const seen = new Map<string, Expected[]>();
  for (const b of rows)
    if (b.stream !== undefined) seen.set(b.stream, [...(seen.get(b.stream) ?? []), b]);
  const drop = new Set<Expected>();
  for (const own of seen.values()) {
    const sorted = [...own].sort((a, b) => a.date.localeCompare(b.date));
    if (sorted[0]!.monthly) sorted.slice(1).forEach((b) => drop.add(b));
    else if (sorted.some((b) => b.date === input.asOf))
      sorted.filter((b) => b.date === end).forEach((b) => drop.add(b));
  }
  return rows.filter((b) => !drop.has(b));
}

export function forecastAccounts(input: DetectionInput, days: number): AccountForecast[] {
  const until = addDays(input.asOf, days);
  const bills = comingUpBills(input, days);
  const transfers = scheduledTransfers(input, days);
  const transfersIn = scheduledTransfersIn(input, days);
  const income = expectedIncome(input, until);

  return input.accounts
    .filter(
      (a) =>
        a.type === "depository" &&
        FORECAST_SUBTYPES.includes(a.subtype ?? "") &&
        a.currentBalanceCents !== null,
    )
    .map((account) => {
      const mine = (rows: Expected[]) => rows.filter((r) => r.accountId === account.id);
      const accountBills = mine(bills);
      const accountIncome = mine(income);
      const accountTransfers = mine(transfers);
      const accountTransfersIn = mine(transfersIn);
      const startOn = balanceDay(account, input.asOf);
      const todayCents =
        account.currentBalanceCents! + expectedBetween(input, account.id, startOn, input.asOf);
      let balance = todayCents;
      const series: { date: string; balanceCents: number }[] = [];
      for (let i = 0; i <= days; i += 1) {
        const date = addDays(input.asOf, i);
        for (const r of accountIncome) if (r.date === date) balance += r.amountCents;
        for (const r of accountTransfersIn) if (r.date === date) balance += r.amountCents;
        for (const r of accountBills) if (r.date === date) balance -= r.amountCents;
        for (const r of accountTransfers) if (r.date === date) balance -= r.amountCents;
        series.push({ date, balanceCents: balance });
      }
      // Past the next likely deposit, when pay comes often at no set day, the series has bills and
      // none of that pay, so its low point says nothing (debugger 11-03: "could drop to -$1,302.94"
      // for a driver paid each week).
      const by = nextUnevenPayBy(input, [account.id]);
      const reliable = series.filter((day) => !by || day.date < by);
      const lowest = (reliable.length > 0 ? reliable : series).reduce((low, day) =>
        day.balanceCents < low.balanceCents ? day : low,
      );
      return {
        accountId: account.id,
        accountName: account.name,
        startCents: account.currentBalanceCents!,
        startOn,
        staleFrom: staleBalanceFrom(account, input.asOf),
        todayCents,
        lowest,
        bills: accountBills,
        income: accountIncome,
        transfersIn: accountTransfersIn,
        days: series,
      };
    });
}

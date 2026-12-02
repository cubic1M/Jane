import {
  ACTIVE_WITHIN_INTERVALS,
  BALANCE_ROLL_MAX_DAYS,
  NEVER_PAYROLL_CATEGORIES,
  PAYCHECK_MIN_CENTS,
  PAYDAY_CLOSE_WEIGHT,
  PAYDAY_GAP_DAYS,
  PAYDAY_MAX_SHIFT_DAYS,
  PAYDAY_MIN_PAYCHECKS,
  PAYDAY_OFF_SCHEDULE_SHARE,
  PAYDAY_POSTING_DAYS,
  PAYROLL_CATEGORIES,
  PAYROLL_LEGACY_CATEGORIES,
  PAYROLL_WORDS,
  SEMI_MONTHLY_MIN_GAP_DAYS,
} from "@/config/detection";
import { normalizeMerchant } from "@/data-sources/merchant";
import { bankingDayOnOrBefore, isBankingDay } from "./business-days";
import { byDate, inLookback } from "./helpers";
import type { DetectionInput, DetectionTransaction } from "./types";
import {
  addDays,
  dayNumber,
  dayOfMonth,
  daysBetween,
  daysInMonth,
  DAYS_PER_WEEK,
  firstOfMonth,
  fromDayNumber,
  LAST_DAY_OF_MONTH,
} from "./units";

// Paydays (spec step 182): when each employer pays, from payroll-like deposits only, so
// $1.02 of interest or a refund is never a payday. Weekly, every two weeks, twice a month
// on fixed days (the 1st and 15th, the 15th and the last day) and monthly, each with the
// shift the employer uses when payday is a weekend or bank holiday: the banking day
// before, the one after, or none (some banks post on weekends). Safe to spend, the
// forecast, the calendar and the chat all plan around these. Pure.

type PayFrequency = "WEEKLY" | "BIWEEKLY" | "SEMI_MONTHLY" | "MONTHLY";
type PayShift = "before" | "after" | "none";

export type PaySchedule = {
  // Stable per employer, e.g. "employer:acme corp".
  key: string;
  employer: string;
  accountId: string;
  frequency: PayFrequency;
  // Twice a month and monthly: the days of the month (31 is the month's last day).
  days: number[];
  // Weekly and every two weeks: one payday before any shift; the rest step from it.
  anchor: string | null;
  shift: PayShift;
  // The latest paycheck, as a positive amount, and its date.
  amountCents: number;
  // The latest paycheck's split between accounts, largest first; accountId is the largest.
  shares: { accountId: string; amountCents: number }[];
  lastDate: string;
  paychecks: number;
  active: boolean;
};

export type Payday = {
  // The day it's expected: its payday, or today for pay due earlier that hasn't come in yet.
  date: string;
  // The day it was due (its payday).
  dueOn: string;
  key: string;
  employer: string;
  amountCents: number;
  accountId: string;
  // How the pay splits between accounts (sums to amountCents).
  shares: { accountId: string; amountCents: number }[];
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PAYROLL_PATTERN = new RegExp(
  `\\b(?:${PAYROLL_WORDS.map((w) => escape(w).replace(/ /g, "\\s*")).join("|")})\\b`,
  "i",
);
// The words banks add to a paycheck aren't the employer: "ACME CORP PAYROLL" is Acme Corp.
const PAY_NOISE = new RegExp(
  `\\b(?:${[...PAYROLL_WORDS, "ppd", "ach", "pay", "dep", "deposit"]
    .map((w) => escape(w).replace(/ /g, "\\s*"))
    .join("|")})\\b`,
  "gi",
);

// A deposit that's a paycheck: big enough, payroll by category or by name, never interest,
// dividends, a refund or a transfer.
export function isPaycheck(t: DetectionTransaction): boolean {
  if (t.amountCents > -PAYCHECK_MIN_CENTS) return false;
  const category = t.pfcDetailed ?? "";
  if ((NEVER_PAYROLL_CATEGORIES as readonly string[]).includes(category)) return false;
  if ((PAYROLL_CATEGORIES as readonly string[]).includes(category)) return true;
  if (PAYROLL_LEGACY_CATEGORIES.includes(category)) return true;
  return PAYROLL_PATTERN.test(`${t.description} ${t.merchantName ?? ""}`);
}

export function employerOf(t: DetectionTransaction): { key: string; name: string } {
  const raw = t.merchantName ?? t.description;
  const cleaned = raw.replace(PAY_NOISE, " ").replace(/\s+/g, " ").trim() || raw;
  const merchant = normalizeMerchant(cleaned);
  return {
    key: merchant?.key ?? cleaned.toLowerCase(),
    name: merchant?.name ?? cleaned,
  };
}

// `shares`: what each account got of the day's pay, largest first (pay split between accounts).
type Deposit = {
  date: string;
  amountCents: number;
  accountId: string;
  shares: { accountId: string; amountCents: number }[];
};

// Each employer's paychecks as they posted, oldest first, by the one definition of a paycheck
// and of whose it is (above). The changes, the lean plan, the paycheck split and life events
// read these, so a paycheck is the same thing everywhere (docs/feature-audit.md, cluster 11).
export function paychecksByEmployer(
  input: DetectionInput,
): { key: string; name: string; deposits: DetectionTransaction[] }[] {
  const groups = new Map<string, { key: string; name: string; deposits: DetectionTransaction[] }>();
  for (const t of input.transactions.filter(isPaycheck).sort(byDate)) {
    const { key, name } = employerOf(t);
    const group = groups.get(key) ?? { key, name, deposits: [] };
    group.deposits.push(t);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// Each employer's paychecks, oldest first; two deposits on one day (pay split between
// accounts) are one paycheck.
function byEmployer(input: DetectionInput) {
  const groups = new Map<string, { name: string; deposits: Deposit[] }>();
  for (const t of inLookback(input).filter(isPaycheck).sort(byDate)) {
    const { key, name } = employerOf(t);
    const group = groups.get(key) ?? { name, deposits: [] };
    const last = group.deposits.at(-1);
    if (last && last.date === t.date) {
      last.amountCents += -t.amountCents;
      const share = last.shares.find((x) => x.accountId === t.accountId);
      if (share) share.amountCents += -t.amountCents;
      else last.shares.push({ accountId: t.accountId, amountCents: -t.amountCents });
      last.shares.sort((a, b) => b.amountCents - a.amountCents);
      last.accountId = last.shares[0]!.accountId;
    } else
      group.deposits.push({
        date: t.date,
        amountCents: -t.amountCents,
        accountId: t.accountId,
        shares: [{ accountId: t.accountId, amountCents: -t.amountCents }],
      });
    groups.set(key, group);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

type Rule = { frequency: PayFrequency; days: number[]; anchor: string | null; shift: PayShift };

const STEPPED: readonly PayFrequency[] = ["WEEKLY", "BIWEEKLY"];
const stepOf = (frequency: PayFrequency) =>
  STEPPED.includes(frequency) ? PAYDAY_GAP_DAYS[frequency] : null;

// Day numbers (src/detection/units.ts) keep the search over every possible schedule fast
// enough to run on each page load.
const toDay = dayNumber;
const fromDay = fromDayNumber;

const banking = new Map<number, boolean>();
function isBanking(day: number): boolean {
  let known = banking.get(day);
  if (known === undefined) {
    known = isBankingDay(fromDay(day));
    banking.set(day, known);
  }
  return known;
}

function shifted(day: number, shift: PayShift): number {
  if (shift === "none") return day;
  const step = shift === "before" ? -1 : 1;
  let d = day;
  while (!isBanking(d)) d += step;
  return d;
}

// The paydays before any shift, from `from` through `until` (day numbers).
function scheduled(rule: Rule, from: number, until: number): number[] {
  const out: number[] = [];
  const step = stepOf(rule.frequency);
  if (step && rule.anchor) {
    const anchor = toDay(rule.anchor);
    for (let d = anchor + Math.ceil((from - anchor) / step) * step; d <= until; d += step)
      out.push(d);
    return out;
  }
  // The first of each month from `from`'s month on.
  for (let first = toDay(firstOfMonth(fromDay(from))); first <= until;) {
    const length = daysInMonth(fromDay(first));
    for (const day of rule.days) {
      const d = first + Math.min(day, length) - 1;
      if (d >= from && d <= until) out.push(d);
    }
    first += length;
  }
  return out;
}

// The days money arrives on a rule, from `from` through `until`, oldest first.
function paydayDays(rule: Rule, from: number, until: number): number[] {
  // A payday a few days outside the range can shift into it.
  const days = scheduled(rule, from - DAYS_PER_WEEK, until + DAYS_PER_WEEK)
    .map((d) => shifted(d, rule.shift))
    .filter((d) => d >= from && d <= until);
  return [...new Set(days)].sort((a, b) => a - b);
}

function paydayDates(rule: Rule, from: string, until: string): string[] {
  return paydayDays(rule, toDay(from), toDay(until)).map(fromDay);
}

// How well a rule explains the paychecks: those on the day, those a day or so off, those
// it doesn't explain, and its paydays that had no paycheck. Stops early (null) once more
// than `allowed` paychecks are off the schedule.
function score(rule: Rule, deposits: number[], allowed: number) {
  const first = deposits[0]! - PAYDAY_POSTING_DAYS;
  const last = deposits.at(-1)! + PAYDAY_POSTING_DAYS;
  // Paydays a weekend or holiday past the last paycheck can still match it, posted early; one that
  // nothing posted early for is not a payday missed.
  const expected = paydayDays(rule, first, last + DAYS_PER_WEEK);
  const open = new Set(expected);
  let exact = 0;
  let unmatched = 0;
  for (const day of deposits) {
    if (open.delete(day)) {
      exact += 1;
      continue;
    }
    let close = false;
    // A day or so either side by the calendar, or banking days early: the Friday before a Monday
    // payday counts as it does where the forecast looks for the deposit (cameIn, below).
    let early = day;
    for (let off = 1; off <= PAYDAY_POSTING_DAYS && !close; off += 1) {
      do early += 1;
      while (!isBanking(early));
      close = open.delete(day - off) || open.delete(day + off) || open.delete(early);
    }
    if (!close && ++unmatched > allowed) return null;
  }
  return { exact, unmatched, missing: [...open].filter((d) => d <= last).length };
}

const SHIFTS: readonly PayShift[] = ["before", "none", "after"];

function candidates(deposits: number[]): Rule[] {
  const rules: Rule[] = [];
  // Weekly and every two weeks: one anchor per position in the cycle near a paycheck.
  for (const frequency of STEPPED) {
    const step = PAYDAY_GAP_DAYS[frequency];
    const anchors = new Map<number, number>();
    for (const day of deposits)
      for (let off = -PAYDAY_MAX_SHIFT_DAYS; off <= PAYDAY_MAX_SHIFT_DAYS; off += 1) {
        const phase = (((day + off) % step) + step) % step;
        if (!anchors.has(phase)) anchors.set(phase, day + off);
      }
    for (const anchor of anchors.values())
      for (const shift of SHIFTS)
        rules.push({ frequency, days: [], anchor: fromDay(anchor), shift });
  }
  // Twice a month and monthly: days of the month near the paychecks (31: the last day).
  const days = new Set<number>();
  for (const day of deposits) {
    const date = fromDay(day);
    const dom = dayOfMonth(date);
    const length = daysInMonth(date);
    for (let off = -PAYDAY_MAX_SHIFT_DAYS; off <= PAYDAY_MAX_SHIFT_DAYS; off += 1)
      if (dom + off >= 1 && dom + off <= LAST_DAY_OF_MONTH) days.add(dom + off);
    if (length - dom <= PAYDAY_MAX_SHIFT_DAYS) days.add(LAST_DAY_OF_MONTH);
  }
  const sorted = [...days].sort((a, b) => a - b);
  for (const shift of SHIFTS) {
    for (const day of sorted)
      rules.push({ frequency: "MONTHLY", days: [day], anchor: null, shift });
    for (const a of sorted)
      for (const b of sorted)
        if (
          b - a >= SEMI_MONTHLY_MIN_GAP_DAYS &&
          a + LAST_DAY_OF_MONTH - b >= SEMI_MONTHLY_MIN_GAP_DAYS
        )
          rules.push({ frequency: "SEMI_MONTHLY", days: [a, b], anchor: null, shift });
  }
  return rules;
}

// The rule that explains an employer's paychecks best, or null when none does.
function payRule(deposits: Deposit[]): Rule | null {
  if (deposits.length < PAYDAY_MIN_PAYCHECKS) return null;
  const allowed = Math.floor(deposits.length * PAYDAY_OFF_SCHEDULE_SHARE);
  const days = deposits.map((d) => toDay(d.date));
  let best: { rule: Rule; off: number; exact: number } | null = null;
  for (const rule of candidates(days)) {
    const scored = score(rule, days, allowed);
    if (!scored || scored.missing > allowed) continue;
    const { exact, unmatched, missing } = scored;
    const close = days.length - exact - unmatched;
    const off = unmatched + missing + close * PAYDAY_CLOSE_WEIGHT;
    // Fewest paychecks off the schedule (a day or so off counting part of one), then most on
    // the day; the first such rule wins (shift "before" first: what most payroll does).
    if (!best || off < best.off || (off === best.off && exact > best.exact))
      best = { rule, off, exact };
  }
  return best?.rule ?? null;
}

// Where Jane has seen an account to: a linked bank, today; an upload, its statement's last day.
const seenTo = (input: DetectionInput, accountId: string) => {
  const statementEnds = input.accounts.find((a) => a.id === accountId)?.balanceAsOf;
  return statementEnds && statementEnds < input.asOf ? statementEnds : input.asOf;
};

// A statement too old to walk its balance to today (BALANCE_ROLL_MAX_DAYS, as safe to spend has it)
// can't say pay comes now either: a payday from it would read as current where nothing else does
// (manager, 11-20: an S7-shaped statement read 46 days on said "Your next payday is Dec 15", and 200
// days on "May 15", while safe to spend said where the statements end).
const tooOldToSay = (input: DetectionInput, accountId: string) => {
  const statementEnds = input.accounts.find((a) => a.id === accountId)?.balanceAsOf;
  return Boolean(
    statementEnds &&
    statementEnds < input.asOf &&
    daysBetween(statementEnds, input.asOf) > BALANCE_ROLL_MAX_DAYS,
  );
};

// Every employer that pays on a schedule. Still paying is judged where the account's data ends: a
// statement that ended a month ago shows no pay since because it ended, not because the job did
// (debug 2, upload S7, 11-20: pay on the 1st and the 15th to Oct 15, a statement to Oct 20, read on
// Nov 20 as "no set schedule yet, about $2,000 a month"), while it's recent enough to say so.
export function paySchedules(input: DetectionInput): PaySchedule[] {
  return byEmployer(input).flatMap(([key, { name, deposits }]): PaySchedule[] => {
    const rule = payRule(deposits);
    if (!rule) return [];
    const last = deposits.at(-1)!;
    return [
      {
        key: `employer:${key}`,
        employer: name,
        accountId: last.accountId,
        ...rule,
        amountCents: last.amountCents,
        shares: last.shares,
        lastDate: last.date,
        paychecks: deposits.length,
        // Still paying is judged where any account that got a share is seen, not only the largest's.
        active: last.shares.some(
          (share) =>
            !tooOldToSay(input, share.accountId) &&
            daysBetween(last.date, seenTo(input, share.accountId)) <=
              PAYDAY_GAP_DAYS[rule.frequency] * ACTIVE_WITHIN_INTERVALS,
        ),
      },
    ];
  });
}

// The days a schedule pays on from `from` through `until` (dates), oldest first.
export function schedulePaydays(schedule: PaySchedule, from: string, until: string): string[] {
  return paydayDates(schedule, from, until);
}

// Has Jane seen the account through `day`? A linked bank, always; an upload, when its statement
// runs that far. Before then a deposit may be in a statement Jane hasn't got, and an upload's
// balance walked forward to today already expects it (expectedBetween, src/detection/forecast.ts).
const seenThrough = (input: DetectionInput, accountId: string, day: string) =>
  seenTo(input, accountId) >= day;

// A payday has come in when a deposit from its employer posted within PAYDAY_POSTING_DAYS of it,
// either side (a day early counts as that payday, not the one before). Early, those are banking
// days: Friday's pay is in on Wednesday when Thursday is Thanksgiving, and Monday's on Friday, so
// pay paid ahead of a holiday or weekend is never expected again or called missed (manager, 11-20).
const postedFrom = (dueOn: string) => {
  let day = dueOn;
  for (let n = 0; n < PAYDAY_POSTING_DAYS; n += 1) day = bankingDayOnOrBefore(addDays(day, -1));
  return day;
};
const cameIn = (s: PaySchedule, dueOn: string) => s.lastDate >= postedFrom(dueOn);

// The part of a payday in accounts Jane has seen through `day`: each share is judged by its own
// account, so a smaller share in a seen account is not hidden by the largest share's account.
// Null when no share's account has been seen that far.
function seenPart(
  input: DetectionInput,
  s: PaySchedule,
  day: string,
): Pick<Payday, "amountCents" | "accountId" | "shares"> | null {
  const shares = s.shares.filter((share) => seenThrough(input, share.accountId, day));
  if (shares.length === 0) return null;
  return {
    amountCents: shares.reduce((sum, share) => sum + share.amountCents, 0),
    accountId: shares[0]!.accountId,
    shares,
  };
}

// Every paycheck expected from today through `until`, soonest first. Pay due today counts today,
// as bills due today do (phone debugger, 11-20: Blue Bottle's $1,650 due that day was left out of
// safe to spend and the low point ahead). Pay that was due up to PAYDAY_POSTING_DAYS ago and
// hasn't come in is still expected, today; after that it's missed (missedPaydays), not counted.
export function expectedPaydays(input: DetectionInput, until: string): Payday[] {
  const late = addDays(input.asOf, -PAYDAY_POSTING_DAYS);
  return paySchedules(input)
    .filter((s) => s.active)
    .flatMap((s) =>
      paydayDates(s, late, until)
        .filter((dueOn) => !cameIn(s, dueOn))
        .flatMap((dueOn): Payday[] => {
          // Pay still to come is all expected; overdue pay only where its account is seen that far.
          const part =
            dueOn >= input.asOf
              ? { amountCents: s.amountCents, accountId: s.accountId, shares: s.shares }
              : seenPart(input, s, dueOn);
          if (!part) return [];
          return [
            {
              date: dueOn < input.asOf ? input.asOf : dueOn,
              dueOn,
              key: s.key,
              employer: s.employer,
              ...part,
            },
          ];
        }),
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

// Pay that didn't come in: each employer's latest payday more than PAYDAY_POSTING_DAYS ago with no
// deposit near it, on a schedule still paying, where Jane has seen the account through the wait.
// It's no longer counted, and said so rather than gone without a word.
export function missedPaydays(input: DetectionInput): Payday[] {
  const waited = addDays(input.asOf, -PAYDAY_POSTING_DAYS - 1);
  return paySchedules(input)
    .filter((s) => s.active)
    .flatMap((s) => {
      const dueOn = paydayDates(s, s.lastDate, waited).at(-1);
      if (!dueOn || cameIn(s, dueOn)) return [];
      const part = seenPart(input, s, addDays(dueOn, PAYDAY_POSTING_DAYS));
      if (!part) return [];
      return [{ date: dueOn, dueOn, key: s.key, employer: s.employer, ...part }];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

// The next paycheck within `days`, or null without a pay schedule.
export function nextPayday(input: DetectionInput, days: number): Payday | null {
  return expectedPaydays(input, addDays(input.asOf, days))[0] ?? null;
}

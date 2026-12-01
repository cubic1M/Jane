import { loadCounting, onlyCountedRows, reconcileLiabilities } from "@/lib/account-copies";
import { monthsBetweenLines } from "@/detection/units";
import { dependantsWords } from "@/planning/tax-profile";
import { DETECTOR_RATES } from "@/config/detectors";
import { ONE_OFF_PAY, RETIREMENT_LUMP_SUM } from "@/config/profile";
import {
  IRA_DISTRIBUTION,
  RETIREMENT_DEPOSIT_WORDS,
  SOCIAL_SECURITY_PAYEE,
} from "@/config/retirement-taxes";
import {
  BUSINESS_SALES_CATEGORIES,
  BUSINESS_SALES_PAYEE,
  CHECK_DEPOSIT,
  LEFT_OUT_INCOME_MIN_CENTS,
  LENDER_PAYMENT_CATEGORIES,
  INCOME_KINDS,
  TAXABLE_INVESTMENT_SUBTYPES,
  type FilingStatus,
} from "@/config/tax";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { demoPayroll } from "@/lib/payroll/demo";
import { hasDemoBank } from "@/lib/plaid/demo";
import { cachedCopy } from "@/lib/read-cache";
import { loadTaxTags } from "@/lib/tax-organizer";
import { loadWorkingProfile } from "@/lib/tax-profile";
import { ADDITIONAL_STANDARD_AGE, federalParams } from "@/config/tax-params";
import { estimateTaxes, type EstimateInput, type TaxEstimate } from "@/planning/tax-estimate";
import { deductibleMortgageInterest } from "@/planning/home-taxes";
import { perPaycheckEffect, type W4Step } from "@/planning/withholding";
import { homeOfficeDeduction, mileageFigure } from "@/planning/self-employed";
import { loadEquityIncome } from "@/lib/equity-income";
import { loadInvestmentTaxes } from "@/lib/investment-taxes";
import { rentalDepreciation, rentalNet } from "@/planning/side-income";
import { formatCents, parseMoneyToCents } from "@/lib/money";
import { loadResidency, residencyFor, type ResidencyView } from "@/lib/tax-states";
import { loadToldResidency } from "@/lib/tax-residency";
import {
  loadToldDependency,
  loadToldChoice,
  loadToldLivedWithSpouse,
  loadToldSpouseItemizes,
  loadToldYesNo,
} from "@/lib/tax-dependency";
import { creditsCountedLines, firstPassFigures, ruleResultsFor } from "@/lib/tax-estimate-rules";
import { countedByRule } from "@/planning/tax-engine/credits";
import type { EvaluateOptions } from "@/planning/tax-engine/evaluate";
import { earnedIncomeHeldLine } from "@/planning/tax-engine/residency-gate";
import { LOCAL_TAXES } from "@/config/tax-states";
import {
  NO_PAY,
  payFrequency,
  paychecksLeft,
  businessSalesSoFar,
  otherIncomeSoFar,
  payFromStubs,
  payFromYtd,
  projectOther,
  scheduledTakeHome,
  takeHomePay,
  taxPaymentNotes,
  type PriorYearPayments,
  taxPaymentsFor,
  taxPaymentsIn,
  taxPaymentsInYear,
  sumPayments,
  type TaxPayment,
  propertyTaxFor,
  yearCovered,
  type PayPicture,
} from "@/planning/tax-income";
import { defaultTaxYear } from "@/planning/tax-pack";
import {
  fixesFrom,
  incomePayers,
  payerKeyOf,
  type TaxCorrectionRow,
  type TaxFixes,
} from "@/planning/tax-corrections";
import { dayLabel } from "@/lib/day-label";
import { formPayer } from "@/planning/tax-documents";
import {
  filingStatusFor,
  payingTogether,
  stateName,
  type FilingRead,
  type ProfileField,
} from "@/planning/tax-profile";
import { DAY_MS, isoDay as iso } from "@/lib/dates";
import { TAX_PAYMENT_WINDOW } from "@/config/tax-payments";
import { todayOf } from "@/lib/today";
import { loadToldPartner } from "@/lib/filing-status";
import { MILES_SELECT, milesIn } from "@/lib/business-miles";
import { yearInterest } from "@/planning/lender-interest";
import { monthsCovered, reachOf } from "@/profile/build";
import { latestByPayer, stoppedPayers } from "@/profile/stopped-payers";

// The tax estimate (spec step 120), loaded from the person's own accounts, pay stubs and
// tax profile: what they'll owe or get back for the year, federal and state. Worked out
// fresh each time, so it's up to date after every sync. Every figure is an estimate.

type Options = { client?: PrismaClient; now?: Date };

export type TaxEstimateView = {
  year: number;
  // How much of the year has gone (1 once it's over).
  elapsed: number;
  // Income so far this year (wages as federal wages, or take-home pay without pay stubs).
  incomeSoFarCents: number;
  estimate: TaxEstimate;
  pay: PayPicture;
  // False when Jane can see paychecks but not what was withheld: it can say the tax, not
  // whether it's a refund.
  withholdingKnown: boolean;
  // Everything Jane assumed, said plainly.
  assumptions: string[];
  // Profile fields filled in from what Jane found, not yet checked.
  unconfirmed: ProfileField[];
  // Spec step 121: paydays, the W-4 change the person sent, their choice to keep a refund
  // this year, and last year's federal refund as it arrived.
  paychecks: {
    // Paychecks so far this year.
    count: number;
    perYear: number | null;
    left: number;
    last: string | null;
    withheldPerPaycheckCents: number;
  };
  w4: { step: W4Step; amountCents: number; changedOn: string } | null;
  // Spec step 122: what the estimate was worked out from, for what-ifs.
  input: EstimateInput;
  // The AGI, earned income and tax before credits the credit rules were priced on.
  ruleFigures: EvaluateOptions;
  // Spec step 165: where the person lived and worked in the year.
  residency: ResidencyView;
  keepRefundYear: number | null;
  lastYearRefundCents: number | null;
  // What the person pointed out on the calculation (src/lib/tax-corrections.ts), already used above.
  corrections: TaxCorrectionRow[];
  fixes: TaxFixes;
  // The tax set-aside's working (src/planning/tax-set-aside.ts): where each figure so far came from.
  soFar: {
    firstSeen: string | null;
    // Months of this year with income in them.
    incomeMonths: number;
    // Who paid the income counted, for "That isn't income".
    payers: { key: string; label: string; cents: number }[];
    federalWithheldCents: number;
    stateWithheldCents: number;
    // Tax payments in the accounts, and those the person told Jane about.
    seenPaidCents: number;
    toldPaidCents: number;
    // Business costs tagged or told, so far and at the year's pace, and the home office.
    businessCostsCents: number;
    businessCostsYearCents: number;
    homeOfficeCents: number;
    // Shop sales counted at an assumed profit share, with no costs tagged.
    profitAssumed: boolean;
    filingStatusKnown: boolean;
  };
};

export async function loadTaxEstimate(
  userId: string,
  {
    client = defaultClient,
    now = new Date(),
    year: asked,
  }: Options & {
    // Spec step 125: a past year, to match a refund to; the usual tax year otherwise.
    year?: number;
  } = {},
): Promise<TaxEstimateView> {
  // Worked out once per piece of work (src/lib/read-cache.ts): Jane's snapshot asks 11 times.
  return cachedCopy(`taxEstimate:${userId}:${iso(now)}:${asked ?? ""}`, client, () =>
    loadTaxEstimateFrom(userId, { client, now, year: asked }),
  );
}

// What the estimate assumed about the person: how they file, where, a move, a city's tax,
// dependants, and the pace a part year is projected at.
function profileAssumptions({
  profile,
  view,
  guessed,
  filingAssumption,
  state,
  residency,
  elapsed,
  firstSeen,
  year,
}: {
  profile: Awaited<ReturnType<typeof loadWorkingProfile>>["profile"];
  view: Awaited<ReturnType<typeof loadWorkingProfile>>["view"];
  guessed: FilingRead["guess"];
  filingAssumption: FilingRead["assumption"];
  state: string | null;
  residency: ResidencyView;
  elapsed: number;
  firstSeen: string | null;
  year: number;
}): string[] {
  const out: string[] = [];
  if (!profile.filingStatus) {
    out.push(
      guessed
        ? `You haven't told me how you file. I see ${guessed.why}, so I've estimated as married filing jointly; tell me if that's wrong.`
        : (filingAssumption ?? "You haven't told me how you file, so I've estimated as single."),
    );
  }
  if (state && view.state.status !== "yours") {
    out.push(`I've assumed you file in ${stateName(state)}; check your tax profile.`);
  }
  for (const m of residency.inUse) {
    out.push(
      `${residency.usingSpotted ? "I've assumed you moved" : "You moved"} from ${stateName(m.from)} to ${stateName(m.to)} on ${dayLabel(m.date, { year: true })}: wages count where you lived on each payday, other income by the days you lived in each state.`,
    );
  }
  if (residency.workState && residency.workState !== state) {
    out.push(`You work for an employer in ${stateName(residency.workState)}.`);
  }
  const local = residency.locality ? LOCAL_TAXES[residency.locality] : undefined;
  if (local) out.push(`You live in ${local.label}, which has its own income tax.`);
  if (view.dependants.status === "found") {
    const counted = profile.childrenUnder17 + profile.otherDependants > 0;
    const found = `the ${dependantsWords(view.dependants.childrenUnder17 ?? 0, view.dependants.otherDependants ?? 0)} in your household`;
    out.push(
      counted
        ? `I've counted ${found}; check them on your tax profile.`
        : `I've counted no dependants yet: say yes to ${found} on your tax profile to count them.`,
    );
  } else if (view.dependants.status !== "yours") {
    out.push(
      view.dependants.hint
        ? `It looks like you have a child, from your payments or a new baby you told me about. I've counted none until you add them on your tax profile: each child under 17 can take up to ${formatCents(federalParams(year).ctc.value.perChild)} off your tax.`
        : "You haven't told me about dependants, so I've counted none.",
    );
  }
  if (elapsed > 0 && elapsed < 1) {
    out.push(
      firstSeen && firstSeen > `${year}-01-01`
        ? `Your accounts start on ${dayLabel(firstSeen, { year: true })}, so I've counted the whole of ${year} at the pace since then.`
        : `Income so far is projected to the end of ${year} at the same pace.`,
    );
  }
  return out;
}

// The age under which someone could be another person's dependent often enough to say what the
// estimate assumed (a qualifying child is under 19, or under 24 and a full-time student).
const DEPENDENT_QUESTION_BELOW_AGE = 24;
export const DEPENDENCY_UNKNOWN_LINE =
  "Jane counted the full standard deduction because you haven't said whether someone can claim you as a dependent.";

// Tax T6: what the itemized deduction assumed, said as facts.
export const ITEMIZED_PAID_SO_FAR_LINE =
  "Jane counted gifts and medical costs paid so far this year, not projected to the year's end.";
export const SPOUSE_ITEMIZES_UNKNOWN_LINE =
  "Jane doesn't know whether your spouse itemizes. If they do, a separate return has no standard deduction and the deductions Jane can see are itemized.";
export const LIVED_WITH_SPOUSE_UNKNOWN_LINE =
  "Jane doesn't know whether you lived with your spouse at any time this year, so it counted Social Security benefits as if you did: on a separate return that way up to 85% of them count.";
export const OVER_25_ONLY_LINE =
  "Jane knows you're 25 or older but not your exact age. It used that for the earned income credit's age test and doesn't know whether you're 65 or older.";
export const UNDER_25_ONLY_LINE =
  "You said you're under 25. Jane used that for the earned income credit's age test and doesn't know your exact age.";
export const birthdayLine = (year: number, extraCents: number) =>
  `Jane took your age as 64 at the end of ${year} from the age you gave. If your birthday is January 1, the IRS counts you as 65 for ${year}, which adds ${formatCents(extraCents)} to the standard deduction.`;
const extraStandardCents = (year: number, status: FilingStatus) =>
  federalParams(year).additionalStandard.value[
    status === "married_joint" || status === "married_separate" ? "married" : "unmarried"
  ];
export const mortgageLimitLine = (limitCents: number, countedCents: number, paidCents: number) =>
  `Mortgage interest counts on the first ${formatCents(limitCents)} of the loans: ${formatCents(countedCents)} of the ${formatCents(paidCents)} counts. Jane used the balance as the loan's size, and a loan taken out before December 16, 2017 has a higher limit.`;
export const mortgageBalanceUnknownLine = (year: number, limitCents: number) =>
  `Jane counted all of the mortgage interest: it has no loan balance read in ${year} to check the ${formatCents(limitCents)} limit against.`;

// An age told on a day, at the tax year's last day: older for a later year, and younger for an earlier
// one (a person told 65 in November 2026 was 64 at the end of 2025: the 65-and-over amounts and the
// childless earned income credit's ages read the year's own age).
// The year's last day counts to its end, so an age told on December 31 itself is not made a year younger.
const ageAtYearEnd = (age: number, on: Date, year: number) =>
  age + Math.floor((Date.UTC(year, 11, 31, 23, 59, 59, 999) - on.getTime()) / (365.25 * DAY_MS));

async function loadTaxEstimateFrom(
  userId: string,
  { client, now, year: asked }: { client: PrismaClient; now: Date; year?: number },
): Promise<TaxEstimateView> {
  // The person's day: at 7pm in Los Angeles UTC's tomorrow moved the year's projection (night
  // round 11-06, charity $160 at 3pm and $161 at 7pm).
  const today = await todayOf(userId, { client, now });
  const year = asked ?? defaultTaxYear(today);
  // A year Jane has no IRS figures for (before 2025, or after the newest one until its parameters
  // are published) throws NoTaxParamsError, the "no_params" state: it is never priced with another
  // year's law, so no surface shows a number labelled with a year it is not the law of. Callers
  // that sit on a page, a card or a chat answer say W-N (noParamsText) in place of a figure.
  federalParams(year);
  const db = scopedFor(userId, client);
  const incomeCategories = [
    ...Object.values(INCOME_KINDS).flatMap((k) => [...k.categories]),
    "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT",
    // Spec step 121: last year's refund, as it arrived this year.
    "INCOME_TAX_REFUND",
  ];
  const jointAccounts = await db.accounts.count({
    where: { name: { contains: "joint", mode: "insensitive" } },
  });
  const counting = await loadCounting(db);
  const countedRows = await onlyCountedRows(counting);
  const [
    { view, profile },
    demo,
    transactions,
    accounts,
    investmentCash,
    loansAll,
    tags,
    stored,
    residency,
    corrections,
  ] = await Promise.all([
    loadWorkingProfile(userId, { client, now }),
    hasDemoBank(userId, { client }),
    db.transactions.findMany({
      where: {
        pending: false,
        OR: [
          { pfcDetailed: { in: incomeCategories } },
          // A shop's card sales, often other income or a deposit (businessSalesSoFar).
          { amountCents: { lt: 0 }, pfcDetailed: { in: [...BUSINESS_SALES_CATEGORIES] } },
        ],
        date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 1, 1)) },
      },
      select: {
        date: true,
        amountCents: true,
        pfcDetailed: true,
        description: true,
        merchantName: true,
      },
      // In a fixed order: the last paycheck decides how many are left in the year.
      orderBy: [{ date: "asc" }, { amountCents: "asc" }, { id: "asc" }],
    }),
    db.accounts.findMany({ where: { type: "investment" }, select: { id: true, subtype: true } }),
    db.investmentTransactions.findMany({
      where: {
        ...countedRows,
        type: "cash",
        date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) },
      },
      select: { date: true, amountCents: true, subtype: true, accountId: true },
    }),
    // Banks report loan interest for the year they're read in: yearInterest keeps the readings of the
    // year asked (December's for last year's estimate in January).
    db.liabilities.findMany({
      select: {
        accountId: true,
        kind: true,
        ytdInterestPaidCents: true,
        aprBps: true,
        lastPaymentDate: true,
        updatedAt: true,
        account: { select: { currentBalanceCents: true } },
      },
    }),
    loadTaxTags(userId, year, { client }),
    db.taxProfiles.findFirst({
      select: {
        payAsOf: true,
        payGrossYtdCents: true,
        payFederalYtdCents: true,
        payStateYtdCents: true,
        payRetirementYtdCents: true,
        payPretaxYtdCents: true,
        w4Step: true,
        w4AmountCents: true,
        w4ChangedOn: true,
        w4Year: true,
        keepRefundYear: true,
        homeOfficeSqFt: true,
        ...MILES_SELECT,
        taxPayments: true,
        rentalPriceCents: true,
        rentalPlacedOn: true,
        sideIncomeKind: true,
      },
    }),
    loadResidency(userId, year, { client }),
    db.taxCorrections.findMany({
      where: { year },
      orderBy: { createdAt: "asc" },
      select: { id: true, kind: true, payerKey: true, label: true, cents: true, paidTo: true },
    }),
  ]);
  // A loan linked twice counts once, with the interest either link reported.
  const loans = reconcileLiabilities(counting, loansAll);

  const fixes = fixesFrom(corrections);
  // "That isn't income": the payer's deposits are left out, today's and later ones.
  const isNotIncome = (t: { amountCents: number; description: string }) =>
    t.amountCents < 0 && fixes.notIncome.has(payerKeyOf(t.description));
  const rows = transactions
    .map((t) => ({ ...t, date: iso(t.date) }))
    .filter((t) => !isNotIncome(t));
  const taxable = new Set(
    accounts.filter((a) => TAXABLE_INVESTMENT_SUBTYPES.includes(a.subtype ?? "")).map((a) => a.id),
  );
  const cash = investmentCash
    .filter((c) => taxable.has(c.accountId))
    .map((c) => ({ date: iso(c.date), amountCents: c.amountCents, subtype: c.subtype }));
  // Only pay dated inside the tax year, by the line's own calendar date: the query reaches into
  // February for the January payments, and a 2026 estimate read in 2027 must not hold a January 2027
  // paycheck (T7; the 2027 estimate does hold it).
  const inTaxYear = (date: string) => Number(date.slice(0, 4)) === year;
  const paychecks = rows.filter(
    (t) =>
      inTaxYear(t.date) &&
      t.amountCents < 0 &&
      t.pfcDetailed !== null &&
      (INCOME_KINDS.w2.categories as readonly string[]).includes(t.pfcDetailed),
  );

  const assumptions: string[] = [];
  let pay: PayPicture;
  if (demo && paychecks.length > 0) {
    // The demo bank's stand-in for a payroll connection.
    pay = payFromStubs(
      demoPayroll.payStubs(
        paychecks.map((t) => ({
          date: t.date,
          amountCents: -t.amountCents,
          payer: (t.merchantName ?? t.description).trim(),
        })),
      ),
      year,
      today,
    );
    assumptions.push("Your pay and withholding come from the demo bank's sample pay stubs.");
  } else if (
    stored?.payAsOf &&
    stored.payGrossYtdCents !== null &&
    // A stub's year-to-date figures are for the year they were read in: a stub from another year
    // says nothing about this one (T7).
    iso(stored.payAsOf).startsWith(String(year))
  ) {
    pay = payFromYtd(
      {
        asOf: iso(stored.payAsOf),
        grossCents: stored.payGrossYtdCents,
        federalCents: stored.payFederalYtdCents ?? 0,
        stateCents: stored.payStateYtdCents ?? 0,
        retirementCents: stored.payRetirementYtdCents ?? 0,
        pretaxCents: stored.payPretaxYtdCents ?? 0,
      },
      year,
      today,
    );
    assumptions.push(
      `Your pay and withholding come from your pay stub as of ${dayLabel(pay.asOf ?? "", { year: true })}, projected at the same pace.`,
    );
  } else {
    pay = NO_PAY();
  }

  // The share of the year the data covers: income from 3 months of statements counts at its
  // pace from the first day seen, not from Jan 1.
  // Where the data ends: an old statement's pace is to its end, and it isn't a lost job either.
  // The newest line of any kind, as the profile reads it (src/profile/stopped-employer.ts), not the
  // newest pay (gate C's sweep, 11-16: two weeks after a paycheck the data read as ended, so the
  // estimate jumped $2,300 overnight; pay on the 1st and the 15th leaves 17-day gaps).
  const [first, last] = await Promise.all(
    (["asc", "desc"] as const).map((order) =>
      db.transactions.findFirst({
        where: { pending: false, date: { lte: new Date(`${today}T00:00:00Z`) } },
        orderBy: { date: order },
        select: { date: true, source: true },
      }),
    ),
  );
  const firstSeen = first ? iso(first.date) : null;
  const dataEnds = last ? iso(last.date) : "";
  const elapsed = yearCovered(year, today, firstSeen, dataEnds || null, last?.source === "csv");
  // With paychecks but no pay stub: take-home pay stands in for wages, and withholding is
  // unknown.
  // A bonus marked as other income (src/categorize/regular-payers.ts) is still wages.
  const bonuses = rows.filter(
    (t) =>
      inTaxYear(t.date) &&
      t.amountCents < 0 &&
      t.pfcDetailed === "INCOME_OTHER" &&
      ONE_OFF_PAY.test(t.description),
  );
  // Regular pay that has stopped, by where the data ends: an old statement isn't a lost job.
  // The same answer the profile gives (src/profile/stopped-payers.ts); nothing in the data, nothing
  // stopped.
  const stopped = stoppedPayers(paychecks, dataEnds);
  const stoppedPay = new Map(
    [...latestByPayer(paychecks)]
      .filter(([key]) => stopped.has(key))
      .map(([key, t]) => [
        key,
        { date: t.date, label: formPayer(t.merchantName ?? t.description) },
      ]),
  );
  // Pay from an employer on a schedule is the year its schedule makes, as the tax cards read it
  // (scheduledTakeHome); the rest is paced.
  const scheduled =
    elapsed > 0 && elapsed < 1 ? scheduledTakeHome(paychecks, year, firstSeen, dataEnds) : null;
  // Pay off any schedule is a year of the profile's month: spread over the lines' span this year
  // (monthsBetweenLines), not paced by the days to today, so it holds still with no new data (debug 2,
  // sweep 13: federal $123 on Nov 20, $65 on Nov 21 from the same two paychecks).
  const payElapsed =
    elapsed > 0 && elapsed < 1 && dataEnds
      ? Math.min(
          1,
          monthsBetweenLines(
            firstSeen && firstSeen > `${year}-01-01` ? firstSeen : `${year}-01-01`,
            dataEnds,
          ) / 12,
        )
      : elapsed;
  const unscheduled = takeHomePay(
    [...paychecks.filter((t) => !scheduled?.covered.has(t)), ...bonuses],
    payElapsed,
    (description) => stoppedPay.has(payerKeyOf(description)),
  );
  const takeHome = unscheduled.soFarCents + (scheduled?.soFarCents ?? 0);
  const takeHomeProjected = unscheduled.projectedCents + (scheduled?.yearCents ?? 0);
  if (pay.source === "none" && elapsed < 1) {
    for (const { date, label } of stoppedPay.values()) {
      assumptions.push(
        `I don't see pay from ${label} since ${dayLabel(date)}, so I haven't carried it on to the end of the year.`,
      );
    }
  }
  const withholdingKnown = pay.source !== "none" || takeHome === 0 || fixes.withheldCents !== null;
  if (!withholdingKnown) {
    assumptions.push(
      "I can see your paychecks but not your pay stubs, so I've used your take-home pay as your wages and can't tell what was withheld. Add your pay stub figures for a refund-or-owe estimate.",
    );
  }
  const paceOf = (cents: number) =>
    elapsed > 0 && elapsed < 1 ? Math.round(cents / elapsed) : cents;
  // "That number's wrong": the person's own figures for wages and withholding so far.
  const wagesSoFar = fixes.wagesCents ?? (pay.source === "none" ? takeHome : pay.soFar.wagesCents);
  const wagesProjected =
    fixes.wagesCents !== null
      ? paceOf(fixes.wagesCents)
      : pay.source === "none"
        ? takeHomeProjected
        : pay.projected.wagesCents;
  if (fixes.wagesCents !== null) assumptions.push("Your wages so far are the figure you gave.");
  // Income on the money pages (src/categorize/cash-income.ts) that isn't a kind counted here: tips
  // are taxable, but Jane can't tell that's what they are, so it says so rather than guess or stay
  // quiet (debugger 11-05: a bartender's $18,340 of cash, and an estimate of $0).
  const leftOutCents = rows
    .filter(
      (t) =>
        t.amountCents < 0 &&
        (t.pfcDetailed === "INCOME_OTHER" ||
          (t.pfcDetailed === "TRANSFER_IN_DEPOSIT" && CHECK_DEPOSIT.test(t.description))) &&
        Number(t.date.slice(0, 4)) === year &&
        !ONE_OFF_PAY.test(t.description) &&
        !BUSINESS_SALES_PAYEE.test(t.description),
    )
    .reduce((sum, t) => sum - t.amountCents, 0);
  if (
    leftOutCents >= LEFT_OUT_INCOME_MIN_CENTS &&
    fixes.wagesCents === null &&
    fixes.selfEmployedCents === null
  ) {
    assumptions.push(
      `${formatCents(leftOutCents)} more came in this year that I can't place, like cash or check deposits, so I've left it out. If it's tips or pay, it's taxable and your tax would be higher: point it out on the calculation.`,
    );
  }
  if (fixes.withheldCents !== null) {
    pay = {
      ...pay,
      soFar: { ...pay.soFar, federalWithheldCents: fixes.withheldCents },
      projected: { ...pay.projected, federalWithheldCents: paceOf(fixes.withheldCents) },
    };
    assumptions.push("Federal tax withheld so far is the figure you gave.");
  }

  // Spec step 123: freelance income less business expenses (tagged, and miles driven), and
  // the home office for the year; estimated payments made from accounts Jane can't see.
  const miles = milesIn(stored, year);
  // The year's own mileage rate; when it is not published yet (2027 until the IRS notice) the miles
  // are left out of the estimate and say so, and the rest of the estimate is priced as usual.
  const mileage = mileageFigure(miles, year);
  if (mileage.awaited) assumptions.push(mileage.awaited);
  const businessSoFar =
    tags.totals.business.totalCents + mileage.deductionCents + fixes.businessCostCents;
  const otherSoFar = otherIncomeSoFar(rows, cash, year, businessSoFar);
  // A shop's card sales (taxes QA): profit is sales less the business expenses tagged; with
  // none tagged, the share of sales the detectors assume, said as an assumption.
  const sales = fixes.selfEmployedCents !== null ? 0 : businessSalesSoFar(rows, year);
  if (fixes.selfEmployedCents !== null) {
    otherSoFar.selfEmploymentCents = fixes.selfEmployedCents - businessSoFar;
    assumptions.push("Your self-employment income so far is the figure you gave.");
  }
  if (sales > 0) {
    const profit =
      businessSoFar > 0 ? sales : Math.round(sales * DETECTOR_RATES.tax.businessProfitShare);
    otherSoFar.selfEmploymentCents += profit;
    if (businessSoFar === 0) {
      assumptions.push(
        `Your card sales so far (${formatCents(sales)}) are business income. I've counted ${Math.round(DETECTOR_RATES.tax.businessProfitShare * 100)}% of them as profit until you tag your business expenses (rent, payroll, supplies), which makes it exact.`,
      );
    }
  }
  // Spec step 124: gains realised this year in taxable investment accounts.
  const gains = (await loadInvestmentTaxes(userId, year, { client, now })).realisedCents;
  // Spec step 219: crypto sold by lot, ESPP sales and ISO exercises.
  const equity = await loadEquityIncome(userId, year, { client, now });
  const paced = {
    ...projectOther(otherSoFar, year, today, elapsed),
    shortTermGainsCents: gains.shortTerm + equity.shortTermGainsCents,
    longTermGainsCents: gains.longTerm + equity.longTermGainsCents,
  };
  // Money taken out of a 401(k) happens once: it doesn't run on to the year's end.
  const lumpSums = rows
    .filter(
      (t) =>
        t.amountCents < 0 &&
        Number(t.date.slice(0, 4)) === year &&
        (INCOME_KINDS.retirement.categories as readonly string[]).includes(t.pfcDetailed ?? "") &&
        RETIREMENT_LUMP_SUM.test(t.description),
    )
    .reduce((s, t) => s - t.amountCents, 0);
  if (lumpSums > 0) {
    paced.retirementCents -= paceOf(lumpSums) - lumpSums;
    assumptions.push(
      `The ${formatCents(lumpSums)} you took out of your 401(k) is taxed as income. Any tax already held back from it isn't counted, and before age 59½ there's usually a 10% penalty too, which isn't counted either.`,
    );
  }
  // Spec step 173: a rental's net (rent less tagged expenses less depreciation, with the
  // passive loss allowance), and a hobby's income without its expenses.
  const sideStored = stored;
  const rentalExpenses = paceOf(tags.totals.rental.totalCents);
  const depreciation =
    sideStored?.rentalPriceCents && sideStored.rentalPlacedOn
      ? rentalDepreciation({
          year,
          priceCents: sideStored.rentalPriceCents,
          placedOn: iso(sideStored.rentalPlacedOn),
        }).cents
      : 0;
  if (paced.rentalCents > 0 || rentalExpenses > 0 || depreciation > 0) {
    const net = rentalNet({
      rentCents: paced.rentalCents,
      expensesCents: rentalExpenses,
      depreciationCents: depreciation,
      otherIncomeCents:
        wagesProjected + paced.selfEmploymentCents + paced.interestCents + paced.dividendsCents,
    });
    paced.rentalCents = net.countedCents;
    if (net.expensesCents + net.depreciationCents > 0) {
      assumptions.push(
        `Your rental: rent less expenses and depreciation comes to ${net.netCents < 0 ? "a loss of " : ""}${formatCents(Math.abs(net.netCents))}${net.suspendedCents > 0 ? `; ${formatCents(net.suspendedCents)} of the loss carries forward` : ""}.`,
      );
    }
  }
  const hobby =
    sideStored?.sideIncomeKind === "hobby" && paced.selfEmploymentCents + businessSoFar > 0;
  const hobbyIncome = hobby
    ? projectOther(
        { ...otherSoFar, selfEmploymentCents: otherSoFar.selfEmploymentCents + businessSoFar },
        year,
        today,
      ).selfEmploymentCents
    : 0;
  if (hobby) {
    paced.selfEmploymentCents = 0;
    assumptions.push(
      "You said your side income is a hobby, so it's taxed with no expenses and no self-employment tax.",
    );
  }
  const homeOffice =
    paced.selfEmploymentCents > 0
      ? Math.min(homeOfficeDeduction(stored?.homeOfficeSqFt ?? null), paced.selfEmploymentCents)
      : 0;
  // Taxes QA: Social Security and traditional IRA withdrawals, as they land in the accounts,
  // projected to the year's end; only Social Security's taxable part counts (the engine).
  const retirementRows = await db.transactions.findMany({
    where: {
      pending: false,
      amountCents: { lt: 0 },
      date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) },
      OR: RETIREMENT_DEPOSIT_WORDS.map((w) => ({
        description: { contains: w, mode: "insensitive" as const },
      })),
    },
    select: { amountCents: true, description: true },
  });
  const benefits = paceOf(
    retirementRows
      .filter((t) => !isNotIncome(t) && SOCIAL_SECURITY_PAYEE.test(t.description))
      .reduce((s, t) => s - t.amountCents, 0),
  );
  const iraDraws = paceOf(
    retirementRows
      .filter((t) => !isNotIncome(t) && IRA_DISTRIBUTION.test(t.description))
      .reduce((s, t) => s - t.amountCents, 0),
  );
  paced.retirementCents += iraDraws;
  if (benefits > 0) {
    assumptions.push(
      `Your Social Security comes to about ${formatCents(benefits)} this year; only the part your other income makes taxable is counted.`,
    );
  }
  if (iraDraws > 0) {
    assumptions.push(
      `Withdrawals from your IRA (about ${formatCents(iraDraws)} this year) are taxed as income.`,
    );
  }
  const other = { ...paced, selfEmploymentCents: paced.selfEmploymentCents - homeOffice };
  const seenList = taxPaymentsIn(rows);
  const typedList = enteredTaxPayments(stored?.taxPayments);
  const seen = taxPaymentsFor(rows, year);
  const typed = sumPayments(taxPaymentsInYear(typedList, year));
  assumptions.push(
    ...taxPaymentNotes(
      [...seenList, ...typedList],
      year,
      await priorYearPayments(db, year, seenList, typedList),
    ),
  );
  const payments = {
    federalCents: seen.federalCents + typed.federalCents + fixes.paid.federalCents,
    stateCents: seen.stateCents + typed.stateCents + fixes.paid.stateCents,
  };
  // The lender's year to date runs from January 1, whenever the linked data starts: paced by the
  // calendar, not by the accounts (debug 2, 11-16: $3,119.50 paid by Nov 16 read as $6,432.87 for
  // the year, paced over the 177 days since the data's first line), and to the day it was read, not
  // today (gate C's calendar sweep, 12-01 to 12-31 over frozen data: the year's interest fell about
  // $0.58 a day). As the student loan card reads it (src/planning/lender-interest.ts); the balance and
  // rate stand in only for a loan whose lender reports interest, read too early in the year or in
  // another year.
  // Paced by the payments seen, as the card does: the year's payments to each kind of loan, and where
  // the data starts.
  const paid = loans.some((l) => l.lastPaymentDate)
    ? await db.transactions.findMany({
        where: {
          pending: false,
          amountCents: { gt: 0 },
          pfcDetailed: { in: Object.values(LENDER_PAYMENT_CATEGORIES) },
          date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) },
        },
        select: { date: true, pfcDetailed: true },
      })
    : [];
  const firstLine = paid.length
    ? await db.transactions.findFirst({ orderBy: { date: "asc" }, select: { date: true } })
    : null;
  const loanInterest = (kind: string) => {
    const mine = loans.filter((l) => l.kind === kind);
    const found = yearInterest(
      mine.map((l) => ({
        ytdInterestPaidCents: l.ytdInterestPaidCents,
        // Each sync writes the lender's figures, and nothing else updates the row.
        readOn: iso(l.updatedAt),
        lastPaymentDate: l.lastPaymentDate ? iso(l.lastPaymentDate) : null,
        balanceCents: l.account.currentBalanceCents,
        aprBps: l.aprBps,
      })),
      year,
      today,
      {
        dates: paid
          .filter((t) => t.pfcDetailed === LENDER_PAYMENT_CATEGORIES[kind])
          .map((t) => iso(t.date)),
        dataFrom: firstLine ? iso(firstLine.date) : null,
      },
    );
    if (!found) return 0;
    return found.from === "lender" || mine.some((l) => (l.ytdInterestPaidCents ?? 0) > 0)
      ? found.cents
      : 0;
  };

  // Taxes QA: a couple's signs (a joint account, two employers, or their word that they have a
  // partner) mean married filing jointly; otherwise single, and head of household is never guessed
  // (T8b, filingStatusFor). What they said arrives settled in the profile (told fact against profile
  // row, the newer wins); the cards read the same guess from the profile's facts.
  const filingRead = filingStatusFor(
    {},
    profile.filingStatus
      ? { filingStatus: profile.filingStatus, answered: ["filingStatus"], at: null }
      : null,
    {
      jointAccounts,
      payrollNames: payingTogether(paychecks),
      partner: await loadToldPartner(userId, { client }),
      children: profile.childrenUnder17 + profile.otherDependants > 0,
    },
  );
  const guessed = filingRead.guess;
  const filingStatus: FilingStatus = filingRead.status;
  const state = profile.state ?? view.state.value;
  assumptions.push(
    ...profileAssumptions({
      profile,
      view,
      guessed,
      filingAssumption: filingRead.assumption,
      state,
      residency,
      elapsed,
      firstSeen,
      year,
    }),
  );

  // The age they told Jane (on the investor profile), at the year's end.
  const told = await db.investorProfiles.findFirst({ select: { age: true, ageOn: true } });
  const statedAge = told?.age != null ? ageAtYearEnd(told.age, told.ageOn ?? now, year) : null;
  // The age range and "25 or older" are answers to the childless earned income credit's age test (25
  // to 64), read as the student card reads them (age25to64 in src/planning/student-tax.ts): a range
  // under 58 or yes counts as 25, no as 24. A range from 58 up is not "25 or older" for this test (it
  // may be past 64), so it gives no age here. None of these says whether they are 65 or older, and
  // the line below says so.
  const band = statedAge === null ? await loadToldChoice(userId, "age_band", { client }) : null;
  const toldOver25 =
    statedAge !== null
      ? null
      : band === "30_to_49" || band === "50_to_57"
        ? true
        : band === "58_to_65" || band === "66_to_72" || band === "73_plus"
          ? null
          : await loadToldYesNo(userId, "age_25_plus", { client });
  const age = statedAge ?? (toldOver25 === true ? 25 : toldOver25 === false ? 24 : null);
  // Whether someone else can claim them as a dependent: it limits the standard deduction. Not said (or
  // "not sure") is the full deduction, and said so when it could matter (someone under 24).
  const dependent = await loadToldDependency(userId, { client });
  // A person who files separately from their spouse is asked nothing; what they said about the
  // spouse's itemizing counts, and without it the better deduction is taken as for anyone else.
  const spouseItemizes =
    filingStatus === "married_separate" ? await loadToldSpouseItemizes(userId, { client }) : null;
  // What the mortgages total, for the $750,000 limit: today's balance stands in for the year's
  // debt only when the lender's reading was taken in this same year; a balance read later says
  // nothing about an earlier year's loan, and then the limit is not applied and the line says so.
  // The balance sits on the account itself, so it is dated by that row's own reading, not by a copy's
  // that reconcileLiabilities may have put on the row.
  const ownReading = new Map(loansAll.map((l) => [l.accountId, iso(l.updatedAt)]));
  const livedWithSpouse =
    filingStatus === "married_separate" ? await loadToldLivedWithSpouse(userId, { client }) : null;
  const mortgages = loans.filter((l) => l.kind === "mortgage");
  const mortgageBalance =
    mortgages.length > 0 &&
    mortgages.every(
      (l) =>
        l.account.currentBalanceCents !== null &&
        (ownReading.get(l.accountId) ?? "").startsWith(`${year}-`),
    )
      ? mortgages.reduce((s, l) => s + Math.abs(l.account.currentBalanceCents ?? 0), 0)
      : null;
  const input: EstimateInput = {
    year,
    filingStatus,
    childrenUnder17: profile.childrenUnder17,
    otherDependants: profile.otherDependants,
    age,
    ...(dependent === null ? {} : { claimedAsDependent: dependent }),
    state,
    residency: residencyFor(
      residency,
      paychecks.map((t) => ({ date: t.date, cents: -t.amountCents })),
    ),
    income: {
      ...other,
      otherCents: hobbyIncome,
      socialSecurityBenefitsCents: benefits,
      wagesCents: wagesProjected + equity.ordinaryCents,
      socialSecurityWagesCents:
        pay.source === "none" || fixes.wagesCents !== null
          ? wagesProjected
          : pay.projected.socialSecurityWagesCents,
    },
    studentLoanInterestCents: loanInterest("student"),
    // "That's a deduction": what the person told Jane might count, off their income.
    ...(fixes.deductionCents > 0 ? { otherAdjustmentsCents: fixes.deductionCents } : {}),
    amtPreferenceCents: equity.amtPreferenceCents,
    mortgageInterestCents: loanInterest("mortgage"),
    mortgageBalanceCents: mortgageBalance,
    ...(spouseItemizes === null ? {} : { spouseItemizes }),
    ...(livedWithSpouse === null ? {} : { livedWithSpouse }),
    charityCents: tags.totals.donation.totalCents,
    medicalCents: tags.totals.medical.totalCents,
    // Spec step 170: property tax paid this year.
    otherStateLocalTaxCents: propertyTaxFor(rows, year),
    federalWithheldCents: pay.projected.federalWithheldCents,
    federalEstimatedPaidCents: payments.federalCents,
    stateWithheldCents: pay.projected.stateWithheldCents,
    stateEstimatedPaidCents: payments.stateCents,
  };
  // The Earned Income Credit is for US citizens and residents (IRS Pub. 519): counted only for
  // someone who told Jane they are a citizen or green card holder, and said when it would have
  // counted (src/planning/tax-engine/residency-gate.ts).
  const toldStatus = await loadToldResidency(userId, { client });
  const eligibleAge = federalParams(input.year).eitc.value.childlessMinAge;
  // Left out INSIDE the estimator (EstimateInput.residentCreditsAllowed), so every re-run of the
  // pure estimator on view.input (what-ifs, family, giving, business structure, multi-year) leaves
  // it out too. The default stays true, so the bench and the goldens do not move.
  if (!toldStatus.allowed) input.residentCreditsAllowed = false;
  // The credit rules (Tax T13): the first pass prices nothing from them; the rules price on its
  // figures and the estimate runs again with their results. No rule for the year: no second run.
  const noCredits = estimateTaxes(input);
  const ruleResults = await ruleResultsFor(userId, noCredits, input, { client, now });
  if (ruleResults.length > 0) input.ruleResults = ruleResults;
  const base = ruleResults.length > 0 ? estimateTaxes(input) : noCredits;
  assumptions.push(...creditsCountedLines(base.ruleCredits));
  const withCredit = toldStatus.allowed
    ? base
    : estimateTaxes({ ...input, residentCreditsAllowed: true });
  if (!toldStatus.allowed) {
    // With an unknown age and no children the credit is left out for that too: what it would be at
    // an eligible age is what is held.
    const heldCents =
      age === null && input.childrenUnder17 === 0
        ? estimateTaxes({ ...input, residentCreditsAllowed: true, age: eligibleAge }).credits
            .earnedIncomeCreditCents
        : withCredit.credits.earnedIncomeCreditCents;
    if (heldCents > 0) assumptions.push(earnedIncomeHeldLine(toldStatus.kind, heldCents));
  }
  // The Earned Income Credit without children needs an age of 25 to 64: unknown, it's left out,
  // and said when it would have counted.
  if (toldStatus.allowed && age === null && input.childrenUnder17 === 0) {
    const atEligibleAge = estimateTaxes({ ...input, age: eligibleAge });
    if (atEligibleAge.credits.earnedIncomeCreditCents > 0) {
      assumptions.push(
        `I haven't counted the Earned Income Credit (up to ${formatCents(atEligibleAge.credits.earnedIncomeCreditCents)}): without children it's for people 25 to 64. Tell me your age and I'll check it.`,
      );
    }
  }
  if (dependent === null && age !== null && age < DEPENDENT_QUESTION_BELOW_AGE) {
    assumptions.push(DEPENDENCY_UNKNOWN_LINE);
  }
  // Itemized deductions (Tax T6): gifts and medical costs are what was paid so far, not paced.
  if (input.charityCents > 0 || input.medicalCents > 0) {
    assumptions.push(ITEMIZED_PAID_SO_FAR_LINE);
  }
  const mortgageCounted = deductibleMortgageInterest(federalParams(year), {
    status: filingStatus,
    interestCents: input.mortgageInterestCents,
    balanceCents: mortgageBalance,
  });
  if (mortgageCounted.limited) {
    assumptions.push(
      mortgageLimitLine(
        mortgageCounted.limitCents,
        mortgageCounted.cents,
        input.mortgageInterestCents,
      ),
    );
  } else if (input.mortgageInterestCents > 0 && mortgageBalance === null) {
    assumptions.push(mortgageBalanceUnknownLine(year, mortgageCounted.limitCents));
  }
  if (filingStatus === "married_separate" && spouseItemizes === null) {
    assumptions.push(SPOUSE_ITEMIZES_UNKNOWN_LINE);
  }
  // Social Security on a separate return: living with the spouse at any time sets the base amount to $0.
  if (
    filingStatus === "married_separate" &&
    livedWithSpouse === null &&
    (input.income.socialSecurityBenefitsCents ?? 0) > 0
  ) {
    assumptions.push(LIVED_WITH_SPOUSE_UNKNOWN_LINE);
  }
  // An age alone cannot show a January 1 birthday, which counts as 65 a year early (Pub. 501).
  // Not said when a spouse who itemizes leaves a separate return no standard deduction to add to.
  if (
    statedAge !== null &&
    statedAge === ADDITIONAL_STANDARD_AGE - 1 &&
    !(filingStatus === "married_separate" && spouseItemizes === true)
  ) {
    assumptions.push(birthdayLine(year, extraStandardCents(year, filingStatus)));
  }
  if (toldOver25 !== null && statedAge === null) {
    assumptions.push(toldOver25 ? OVER_25_ONLY_LINE : UNDER_25_ONLY_LINE);
  }
  // Spec step 219: crypto, ESPP and ISO income, said plainly.
  if (equity.ordinaryCents > 0) {
    assumptions.push(
      `I've added ${formatCents(equity.ordinaryCents)} of ESPP and option sale income to your wages. If your W-2 already includes it, your estimate is that much too high.`,
    );
  }
  if (base.amtCents > 0) {
    assumptions.push(
      `Options you exercised and still hold count toward the alternative minimum tax: about ${formatCents(base.amtCents)}.`,
    );
  }
  // Paydays: how often, and how many are left this year.
  const frequency = payFrequency(paychecks.map((t) => t.date));
  const lastPay =
    paychecks
      .map((t) => t.date)
      .sort()
      .at(-1) ?? null;
  const left = frequency && lastPay && elapsed < 1 ? paychecksLeft(lastPay, frequency.perYear) : 0;

  // Spec step 121: a W-4 change the person sent counts for the paychecks after it.
  let estimate = base;
  const w4 =
    stored?.w4Year === year && stored.w4Step && stored.w4AmountCents !== null && stored.w4ChangedOn
      ? {
          step: stored.w4Step as W4Step,
          amountCents: stored.w4AmountCents,
          changedOn: iso(stored.w4ChangedOn),
        }
      : null;
  if (w4 && frequency && withholdingKnown) {
    const per = perPaycheckEffect(w4.step, w4.amountCents, base.marginalRate, frequency.perYear);
    // Paychecks already paid since (the demo's sample stubs don't change) and those to come.
    const since = pay.source === "demo" ? paychecks.filter((t) => t.date > w4.changedOn).length : 0;
    const after =
      since +
      (lastPay && lastPay >= w4.changedOn ? left : paychecksLeft(w4.changedOn, frequency.perYear));
    const delta = per * Math.min(after, frequency.perYear);
    estimate = {
      ...base,
      paidCents: base.paidCents + delta,
      refundCents: base.refundCents + delta,
    };
    assumptions.push(
      `It includes the W-4 change you sent on ${dayLabel(w4.changedOn, { year: true })}.`,
    );
  }
  const lastYearRefundCents = rows
    .filter(
      (t) =>
        t.pfcDetailed === "INCOME_TAX_REFUND" &&
        t.amountCents < 0 &&
        t.date.startsWith(String(year)) &&
        /\b(?:IRS|TREAS 310|US TREASURY|U\.S\. TREASURY)\b/i.test(
          `${t.description} ${t.merchantName ?? ""}`,
        ),
    )
    .reduce((s, t) => s - t.amountCents, 0);

  // The deposits the estimate counted as income, whoever paid them.
  const incomeCategorySet = new Set<string>(
    Object.values(INCOME_KINDS).flatMap((k) => [...k.categories]),
  );
  const counted = rows.filter(
    (t) =>
      t.amountCents < 0 &&
      t.date.startsWith(String(year)) &&
      ((t.pfcDetailed !== null && incomeCategorySet.has(t.pfcDetailed)) ||
        (sales > 0 && BUSINESS_SALES_PAYEE.test(t.description)) ||
        bonuses.includes(t)),
  );
  const otherSoFarCents = Object.entries(otherSoFar)
    .filter(([key]) => key !== "qualifiedDividendsCents")
    .reduce((sum, [, cents]) => sum + cents, 0);
  return {
    year,
    elapsed,
    incomeSoFarCents: wagesSoFar + otherSoFarCents,
    estimate,
    pay,
    withholdingKnown,
    assumptions,
    unconfirmed: profile.unconfirmed,
    input,
    // What the credit rules price on (the first pass, before any credit): the scan prices their cards
    // on the same figures the estimate used (src/lib/tax-rule-figures.ts).
    ruleFigures: {
      ...firstPassFigures(noCredits, input),
      // The estimate's own number for each credit (everything that might apply, at its high end, when
      // that differs from what is counted), so a card never promises more than the estimate gives.
      creditWorthCents: countedByRule(
        estimate.ruleCredits?.mostCredits?.applied ?? estimate.ruleCredits?.applied ?? [],
      ),
    },
    residency,
    paychecks: {
      count: paychecks.filter((t) => t.date <= today).length,
      perYear: frequency?.perYear ?? null,
      left,
      last: lastPay,
      withheldPerPaycheckCents:
        pay.source !== "none" && paychecks.length > 0
          ? Math.round(
              pay.soFar.federalWithheldCents /
                Math.max(1, paychecks.filter((t) => t.date <= today).length),
            )
          : 0,
    },
    w4,
    keepRefundYear: stored?.keepRefundYear ?? null,
    lastYearRefundCents: lastYearRefundCents > 0 ? lastYearRefundCents : null,
    corrections,
    fixes,
    soFar: {
      firstSeen,
      // Months with income, never more than the data covers: paychecks on Oct 31 and Nov 14 are
      // two calendar months but 28 days of data, not "2 months of income" (debug 2, 11-17). The
      // data reaches where the profile says it does ("4 months of data" for Jul 24 to a recent
      // line), not its newest line: an upload's statement closes a week on, a bank's reaches today.
      incomeMonths: Math.min(
        new Set(counted.filter((t) => t.date <= today).map((t) => t.date.slice(0, 7))).size,
        firstSeen
          ? monthsCovered(
              firstSeen,
              dataEnds
                ? reachOf(
                    [{ date: dataEnds, ...(last?.source === "csv" ? { uploadedOn: today } : {}) }],
                    today,
                  )
                : today,
            )
          : 12,
      ),
      payers: incomePayers(counted),
      federalWithheldCents: pay.soFar.federalWithheldCents,
      stateWithheldCents: pay.soFar.stateWithheldCents,
      seenPaidCents: seen.federalCents + seen.stateCents,
      toldPaidCents:
        typed.federalCents + typed.stateCents + fixes.paid.federalCents + fixes.paid.stateCents,
      businessCostsCents: hobby ? 0 : businessSoFar,
      businessCostsYearCents: hobby ? 0 : paceOf(businessSoFar),
      homeOfficeCents: homeOffice,
      profitAssumed: sales > 0 && businessSoFar === 0,
      filingStatusKnown: Boolean(profile.filingStatus),
    },
  };
}

// Spec step 123: estimated tax payments the person told Jane about, for the tax year (Feb 1
// to Jan 31 of the next year, like the ones seen in transactions).
// ref: the tax_payments row a payment Jane made for the person was recorded from, so a repair finds
// its own entry (and not another payment of the same amount).
export type EnteredTaxPayment = {
  date: string;
  cents: number;
  to: "federal" | "state";
  ref?: string;
};

export function parseTaxPayments(value: unknown): EnteredTaxPayment[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (p): p is EnteredTaxPayment =>
      typeof p === "object" &&
      p !== null &&
      typeof (p as EnteredTaxPayment).date === "string" &&
      Number.isInteger((p as EnteredTaxPayment).cents) &&
      ((p as EnteredTaxPayment).to === "federal" || (p as EnteredTaxPayment).to === "state"),
  );
}

// What the year before left, read only when this year has a federal payment dated before the first
// installment's due date (the one that may be last year's balance): whether estimates were paid in
// the year before (its June to January installments, seen or told) and the year before's balance
// due from a confirmed prior return (its refund line, negative when the person owed). Never
// borrowed from anywhere else: no return, no known balance, no flag.
async function priorYearPayments(
  db: ReturnType<typeof scopedFor>,
  year: number,
  seen: readonly TaxPayment[],
  typed: readonly TaxPayment[],
): Promise<PriorYearPayments> {
  const none = { paidEstimates: false, balanceDueCents: null };
  const W = TAX_PAYMENT_WINDOW;
  const mayBeBalance = [...seen, ...typed].some(
    (p) =>
      p.to === "federal" &&
      p.date >= `${year}-${W.yearFrom}` &&
      p.date <= `${year}-${W.firstEstimateDue}`,
  );
  if (!mayBeBalance) return none;
  const from = `${year - 1}-${W.priorEstimatesFrom}`;
  const to = `${year}-${W.nextYearTo}`;
  const [earlier, returns] = await Promise.all([
    db.transactions.findMany({
      where: {
        pending: false,
        pfcDetailed: "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT",
        amountCents: { gt: 0 },
        date: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(Date.UTC(year, 0, 1)) },
      },
      select: {
        date: true,
        amountCents: true,
        pfcDetailed: true,
        description: true,
        merchantName: true,
      },
    }),
    db.priorReturns.findMany({ where: { status: "confirmed" }, select: { fields: true } }),
  ]);
  const inRange = (p: TaxPayment) => p.to === "federal" && p.date >= from && p.date <= to;
  const paidEstimates = [
    ...taxPaymentsIn(earlier.map((t) => ({ ...t, date: iso(t.date) }))),
    ...seen,
    ...typed,
  ].some(inRange);
  let balanceDueCents: number | null = null;
  for (const r of returns) {
    const f = (r.fields ?? {}) as Record<string, unknown>;
    // The field is dollars as the person confirmed it, possibly "-2,000.00".
    const refund = typeof f.refund === "string" ? parseMoneyToCents(f.refund) : null;
    if (Number(f.taxYear) === year - 1 && refund !== null && refund < 0) {
      balanceDueCents = -refund;
    }
  }
  return { paidEstimates, balanceDueCents };
}

function enteredTaxPayments(value: unknown): TaxPayment[] {
  return parseTaxPayments(value).map((p) => ({ date: p.date, cents: p.cents, to: p.to }));
}

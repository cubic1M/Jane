import {
  INCOME_KINDS,
  MAX_BUSINESS_MILES,
  MAX_HOME_OFFICE_SQFT,
  SET_ASIDE_RECENT_DAYS,
} from "@/config/tax";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { adviceMode } from "@/lib/advice-mode";
import { MILES_SELECT, milesIn, milesWritten } from "@/lib/business-miles";
import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { log } from "@/lib/log";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import {
  loadTaxEstimate,
  parseTaxPayments,
  type EnteredTaxPayment,
  type TaxEstimateView,
} from "@/lib/tax-estimate";
import {
  homeOfficeDeduction,
  mileageFigure,
  quarterlyPlan,
  setAsideRate,
  type QuarterlyPlan,
} from "@/planning/self-employed";
import { loadTaxTags } from "@/lib/tax-organizer";
import { estimateTaxes } from "@/planning/tax-estimate";
import { defaultTaxYear, estimatedTaxDates } from "@/planning/tax-pack";
import { payeeOf } from "@/planning/tax-tags";
import { isoDay as iso } from "@/lib/dates";
import { chatToday, todayOf } from "@/lib/today";

// Freelancers' taxes (spec step 123), from the same estimate as /taxes: business expenses
// (tagged), the home office and mileage helpers, what to set aside from each payment and the
// quarterly estimated payments, each reminded before its due date. The set-aside and the
// quarterly amounts are demo advice: real accounts get the dates and the helpers.

type Options = { client?: PrismaClient; now?: Date };

export class SelfEmployedError extends Error {}

export type SelfEmployedView = {
  year: number;
  // Freelance or gig income this year (or on the profile).
  active: boolean;
  advice: boolean;
  estimate: TaxEstimateView;
  // Money in from freelance work so far this year.
  freelanceInCents: number;
  businessCents: number;
  homeOffice: { sqft: number | null; deductionCents: number };
  // `awaited` is the W-N sentence when the year's IRS rate is not published (the figure is then 0 and
  // must not be shown as a deduction).
  mileage: { miles: number; deductionCents: number; awaited: string | null };
  // The same for the person's own calendar year, which is what "this year" means in the chat. Its
  // `awaited` is set whenever that year's rate is not published, also with 0 miles.
  thisYearMiles: { year: number; miles: number; deductionCents: number; awaited: string | null };
  // Share of each payment to set aside (0–0.5).
  setAsideRate: number;
  federal: QuarterlyPlan;
  state: QuarterlyPlan | null;
  // Freelance payments in the last SET_ASIDE_RECENT_DAYS days, with what to set aside.
  recent: { id: string; date: string; payer: string; cents: number; setAsideCents: number }[];
  payments: EnteredTaxPayment[];
  // A "Taxes set aside" goal for the year exists.
  setAsideGoal: boolean;
};

const total = (e: ReturnType<typeof estimateTaxes>) => e.totalTaxCents + (e.state?.taxCents ?? 0);

export async function loadSelfEmployed(
  userId: string,
  {
    client = defaultClient,
    now = new Date(),
    loaded,
  }: Options & { loaded?: { estimate: TaxEstimateView; advice: boolean } } = {},
): Promise<SelfEmployedView> {
  const [estimate, advice] = loaded
    ? [loaded.estimate, loaded.advice]
    : await Promise.all([loadTaxEstimate(userId, { client, now }), adviceMode(userId, { client })]);
  const year = estimate.year;
  const today = await chatToday(userId, { client, now });
  const db = scopedFor(userId, client);
  const [freelance, profile, business] = await Promise.all([
    db.transactions.findMany({
      where: {
        pending: false,
        amountCents: { lt: 0 },
        pfcDetailed: { in: [...INCOME_KINDS.self_employed.categories] },
        date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) },
      },
      select: { id: true, date: true, amountCents: true, description: true, merchantName: true },
      orderBy: [{ date: "desc" }, { id: "asc" }],
    }),
    db.taxProfiles.findFirst({
      select: {
        incomeKinds: true,
        homeOfficeSqFt: true,
        ...MILES_SELECT,
        taxPayments: true,
      },
    }),
    loadTaxTags(userId, year, { client }),
  ]);
  const setAsideGoal =
    (await db.savingsGoals.count({ where: { name: `Taxes set aside for ${year}` } })) > 0;
  const freelanceIn = freelance.reduce((s, t) => s - t.amountCents, 0);
  // Spec step 173: rental profit has no tax taken out either, so it's on the quarterly plan.
  const active =
    freelanceIn > 0 ||
    // A shop's card sales count too (taxes QA).
    estimate.input.income.selfEmploymentCents > 0 ||
    estimate.input.income.rentalCents > 0 ||
    (profile?.incomeKinds.some((k) => k === "self_employed" || k === "rental") ?? false);

  // The tax freelance income adds, from running the estimate without it.
  const input = estimate.input;
  const without = estimateTaxes({ ...input, income: { ...input.income, selfEmploymentCents: 0 } });
  const elapsed = estimate.elapsed > 0 ? estimate.elapsed : 1;
  const freelanceYear = Math.round(freelanceIn / Math.min(1, elapsed));
  const rate = setAsideRate({
    taxWithCents: total(estimate.estimate),
    taxWithoutCents: total(without),
    freelanceInCents: freelanceYear,
  });

  const e = estimate.estimate;
  const dueDates = estimatedTaxDates(year);
  // Paychecks seen but not what's withheld: the tax on that pay counts as covered, as the estimate
  // says it assumes, so only income with nothing taken out needs paying (debugger 11-05: all of
  // someone's tax on their wages planned as one payment in January).
  const onWagesAlone = estimate.withholdingKnown
    ? null
    : estimateTaxes({
        ...input,
        income: {
          ...input.income,
          selfEmploymentCents: 0,
          interestCents: 0,
          dividendsCents: 0,
          qualifiedDividendsCents: 0,
          shortTermGainsCents: 0,
          longTermGainsCents: 0,
          rentalCents: 0,
          retirementCents: 0,
          unemploymentCents: 0,
          otherCents: 0,
        },
      });
  const withheld = onWagesAlone
    ? onWagesAlone.totalTaxCents
    : estimate.pay.projected.federalWithheldCents;
  const federal = quarterlyPlan({
    dueDates,
    today,
    totalTaxCents: e.totalTaxCents,
    withheldCents: withheld,
    paidCents: input.federalEstimatedPaidCents,
  });
  const state =
    e.state && e.state.kind !== "none"
      ? quarterlyPlan({
          dueDates,
          today,
          totalTaxCents: e.state.taxCents,
          withheldCents: onWagesAlone
            ? (onWagesAlone.state?.taxCents ?? 0)
            : estimate.pay.projected.stateWithheldCents,
          paidCents: input.stateEstimatedPaidCents,
        })
      : null;

  const since = iso(new Date(now.getTime() - SET_ASIDE_RECENT_DAYS * 86_400_000));
  const miles = milesIn(profile, year);
  // "This year" in the chat is the person's own calendar year, which in January to April is not the
  // tax year this view is for: the miles counted there are that year's, priced with its own rate,
  // and a year whose rate is not published says so even with no miles (walk fault 1).
  const calendarYear = Number(today.slice(0, 4));
  const calendarMiles = milesIn(profile, calendarYear);
  return {
    year,
    active,
    advice,
    estimate,
    freelanceInCents: freelanceIn,
    businessCents: business.totals.business.totalCents,
    homeOffice: {
      sqft: profile?.homeOfficeSqFt ?? null,
      deductionCents: homeOfficeDeduction(profile?.homeOfficeSqFt ?? null),
    },
    mileage: { miles, ...mileageFigure(miles, year) },
    thisYearMiles: {
      year: calendarYear,
      miles: calendarMiles,
      ...mileageFigure(calendarMiles, calendarYear),
      awaited: mileageFigure(1, calendarYear).awaited,
    },
    setAsideRate: rate,
    federal,
    state,
    recent: freelance
      .map((t) => ({ ...t, date: iso(t.date) }))
      .filter((t) => t.date >= since)
      .map((t) => ({
        id: t.id,
        date: t.date,
        payer: payeeOf(t),
        cents: -t.amountCents,
        setAsideCents: Math.round(-t.amountCents * rate),
      })),
    payments: parseTaxPayments(profile?.taxPayments),
    setAsideGoal,
  };
}

async function audit(userId: string, fields: string, via: "chat" | "page") {
  await logAudit(
    { type: "user", id: userId },
    "tax_profile_changed",
    { type: "user", id: userId },
    { fields, via },
  );
}

// The home office, in square feet (simplified method); null clears it.
export async function saveHomeOffice(
  userId: string,
  sqft: number | null,
  { client = defaultClient, via }: Options & { via: "chat" | "page" },
): Promise<void> {
  if (sqft !== null && (!Number.isInteger(sqft) || sqft <= 0 || sqft > MAX_HOME_OFFICE_SQFT * 10)) {
    throw new SelfEmployedError("Give the office's size in whole square feet.");
  }
  await scopedFor(userId, client).taxProfiles.upsert({
    where: { userId },
    create: { userId, homeOfficeSqFt: sqft },
    update: { homeOfficeSqFt: sqft },
  });
  await audit(userId, "homeOffice", via);
}

// Business miles driven so far in a year: set, or add to. The year is kept apart from every other
// (walk fault 1: a January entry replaced the year before). A chat entry ("I drove 10 miles") is
// for the calendar year of the person's own day, the year the chat quotes before it saves
// (selfEmployedReply); the miles box on the freelance page is for the tax year the page shows, which
// in January to April is still last year's.
export async function saveMiles(
  userId: string,
  miles: number,
  {
    client = defaultClient,
    now = new Date(),
    via,
    add = false,
  }: Options & { via: "chat" | "page"; add?: boolean },
): Promise<number> {
  if (!Number.isInteger(miles) || miles < 0 || miles > MAX_BUSINESS_MILES) {
    throw new SelfEmployedError("Give the miles as a whole number.");
  }
  const today = await todayOf(userId, { client, now });
  const year = via === "page" ? defaultTaxYear(today) : Number(today.slice(0, 4));
  // Read, add and write under one lock, so a page save for one year and a chat save for another
  // cannot each write the whole object from an older read and drop the other's year.
  const next = await personTransaction(
    userId,
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`business-miles:${userId}`}))`;
      const current = await tx.taxProfile.findFirst({
        where: { userId },
        select: MILES_SELECT,
      });
      const total = Math.min(MAX_BUSINESS_MILES, add ? milesIn(current, year) + miles : miles);
      const written = milesWritten(current, year, total);
      await tx.taxProfile.upsert({
        where: { userId },
        create: { userId, ...written },
        update: written,
      });
      return total;
    },
    client,
  );
  await audit(userId, "businessMiles", via);
  return next;
}

// The lock every write of the entered tax payments list takes (a settled estimate, a recording).
export const taxPaymentsLock = (userId: string) => `tax-payments:${userId}`;

// An estimated tax payment the person made from an account Jane can't see.
export async function recordTaxPayment(
  userId: string,
  payment: EnteredTaxPayment,
  options: Options & { via: "chat" | "page" },
): Promise<void> {
  await recordTaxPayments(userId, [payment], options);
}

// Several payments in one write (a quarter's federal and state), so they are saved together or
// not at all: a retry never finds one of them already there. "Today" is the person's own day.
export async function recordTaxPayments(
  userId: string,
  payments: EnteredTaxPayment[],
  { client = defaultClient, now = new Date(), via }: Options & { via: "chat" | "page" },
): Promise<void> {
  const today = await todayOf(userId, { client, now });
  for (const payment of payments) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payment.date) || payment.date > today) {
      throw new SelfEmployedError("Give the day you paid, today or before.");
    }
    if (!Number.isInteger(payment.cents) || payment.cents <= 0) {
      throw new SelfEmployedError("Give the amount you paid.");
    }
    if (payment.to !== "federal" && payment.to !== "state")
      throw new SelfEmployedError("Federal or state?");
  }
  if (payments.length === 0) return;
  // Read, add and write under the lock a settled estimate takes, so neither drops the other's entry.
  await personTransaction(
    userId,
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${taxPaymentsLock(userId)}))`;
      const current = await tx.taxProfile.findFirst({
        where: { userId },
        select: { taxPayments: true },
      });
      const list = [
        ...parseTaxPayments(current?.taxPayments),
        ...payments,
      ] as unknown as Prisma.InputJsonArray;
      await tx.taxProfile.upsert({
        where: { userId },
        create: { userId, taxPayments: list },
        update: { taxPayments: list },
      });
    },
    client,
  );
  // The payments are saved: a failure of the records after them must not fail the call, or a
  // retry would append the same payments again.
  try {
    await audit(userId, "taxPayments", via);
    for (const payment of payments) {
      await track(userId, "tax_payment_recorded", { to: payment.to, via });
    }
  } catch (error) {
    log.error("Tax payment saved, but its audit or event failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

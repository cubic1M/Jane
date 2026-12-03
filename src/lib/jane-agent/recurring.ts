import { FORECAST_DAYS } from "@/config/detection";
import type { DetectionInput } from "@/detection/types";
import { loadDetectionInput } from "@/detection/input";
import { billsNextMonth } from "@/detection/forecast";
import { employerOf, isPaycheck, nextPayday } from "@/detection/paydays";
import { billsAheadOf } from "@/detectors/recurring-source";
import type { BillsAhead, RecurringRow } from "@/profile/build";
import { recurringCharges, type RecurringCharge } from "@/detection/subscriptions";
import type { PrismaClient } from "@/generated/prisma/client";
import { scopedFor } from "@/lib/db-scoped";
import { findingByKey } from "./finding-by-key";

// What charges the person on a schedule and when they're next paid (spec step 88), from the
// same loaders as the Subscriptions page and safe to spend, for the chat's rule answers and
// Claude's subscriptions tool. Each charge carries the open finding about it, if any.

export type Charge = RecurringCharge & { openFindingId: string | null };

export type Recurring = {
  charges: Charge[];
  // The next paycheck: when, from whom, about how much.
  nextIncome: { date: string; from: string; amountCents: number } | null;
  // The latest paycheck that came in (a deposit that is pay), as the day's deposits add up.
  lastIncome?: { date: string; from: string; amountCents: number } | null;
  // The next month's bills as Coming up lists them (the same input and function as /bills).
  billsAhead?: BillsAhead;
};

// The latest deposit that is pay (a paycheck by its category or its name), as that day's deposits
// add up: pay split between accounts is one paycheck.
export function lastPaycheckOf(input: DetectionInput): Recurring["lastIncome"] {
  const paid = input.transactions.filter((t) => isPaycheck(t) && t.date <= input.asOf);
  const lastDay = paid.reduce<string | null>(
    (d, t) => (d === null || t.date > d ? t.date : d),
    null,
  );
  if (lastDay === null) return null;
  const deposits = paid.filter((t) => t.date === lastDay);
  return {
    date: lastDay,
    from: employerOf(deposits[0]).name,
    amountCents: deposits.reduce((sum, t) => sum + Math.abs(t.amountCents), 0),
  };
}

export async function loadRecurring(
  userId: string,
  { client, now }: { client: PrismaClient; now: Date },
): Promise<Recurring> {
  const db = scopedFor(userId, client);
  const [input, confirmed, findings] = await Promise.all([
    loadDetectionInput(userId, { client, now }),
    db.subscriptionChecks.findMany({
      where: { isSubscription: true },
      select: { merchantKey: true },
    }),
    db.findings.findMany({
      where: { status: { in: ["new", "shown"] } },
      select: { id: true, key: true, type: true, createdAt: true },
    }),
  ]);
  input.subscriptionMerchantKeys = confirmed.map((c) => c.merchantKey);
  const findingFor = findingByKey(findings);
  // The same payday as safe to spend (src/planning/safe-to-spend.ts, spec step 182).
  const payday = nextPayday(input, FORECAST_DAYS);
  const nextIncome = payday
    ? { date: payday.date, from: payday.employer, amountCents: payday.amountCents }
    : null;
  const lastIncome = lastPaycheckOf(input);
  return {
    charges: recurringCharges(input).map((r) => ({
      ...r,
      openFindingId: findingFor.get(r.key) ?? null,
    })),
    nextIncome,
    lastIncome,
    billsAhead: billsAheadOf(billsNextMonth(input)),
  };
}

// A year of the person's subscriptions as the chat counts them (the same charges as
// loadRecurring), for the brief's suggestion to share.
export async function subscriptionYear(
  userId: string,
  { client, now }: { client: PrismaClient; now: Date },
): Promise<{
  yearlyCents: number;
  count: number;
  recurring: readonly RecurringRow[];
  billsAhead?: BillsAhead;
}> {
  const { charges, billsAhead } = await loadRecurring(userId, { client, now });
  const subs = charges.filter((c) => c.subscription);
  return {
    yearlyCents: subs.reduce((a, c) => a + c.annualCostCents, 0),
    count: subs.length,
    billsAhead,
    // Every row of the page, so a card names only what the page lists.
    recurring: charges.map((c) => ({
      merchantKey: c.merchantKey,
      subscription: c.subscription,
      lastAmountCents: c.lastAmountCents,
      annualCostCents: c.annualCostCents,
    })),
  };
}

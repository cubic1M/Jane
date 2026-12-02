import { loadDetectionInput } from "@/detection/input";
import { expectedIncome, comingUpBills, billsNextMonth } from "@/detection/forecast";
import { COMING_UP_DAYS } from "@/config/home";
import type { DetectionInput } from "@/detection/types";
import { addDays } from "@/detection/units";
import type { PrismaClient } from "@/generated/prisma/client";
import { comingUp, type ComingUpBill, type ComingUpRow } from "@/insights/coming-up";
import type { Deadline } from "@/insights/deadlines";
import { db as defaultClient } from "@/lib/db";
import {
  DEADLINE_SOURCES,
  listDeadlines,
  transactionDeadlines,
  transactionDeadlinesFrom,
} from "./deadlines";

// What's coming up, from one place (docs/feature-audit.md, cluster 3): the bills forecast
// (spec step 16), the deposits expected, and every deadline (spec step 71: renewals, trials,
// return windows, card and loan due dates, documents, policies, open enrollment and the
// person's own dates). Today, the Ahead hub and the money calendar (spec step 38) all read it,
// so a date is the same everywhere. Bill reminders (spec step 32) and bill pay (spec step 145)
// work from the same forecast and the bank's own due dates.

type Deposit = { merchant: string; date: string; amountCents: number };

export type ComingUp = {
  asOf: string;
  // The detection input it was worked out from, for readers that need more of it.
  input: DetectionInput;
  bills: ComingUpBill[];
  deposits: Deposit[];
  deadlines: Deadline[];
};

// The regular bills expected in the next `days` days, soonest first. Pure.
export function billsAhead(input: DetectionInput, days: number): ComingUpBill[] {
  return comingUpBills(input, days).map(({ merchant, date, amountCents }) => ({
    merchant,
    date,
    amountCents,
  }));
}

// Home's coming-up rows (and so the chat's "what's coming up" answer): the bills are billsNextMonth's,
// the same month window and the same count /bills and the low balance card use, and every row is
// kept: how many are drawn is the page's to cap, never the count or the total. Pure.
export function comingUpRows(input: DetectionInput, deadlines: Deadline[]): ComingUpRow[] {
  return comingUp(
    billsNextMonth(input).map(({ merchant, date, amountCents }) => ({
      merchant,
      date,
      amountCents,
    })),
    deadlines,
    input.asOf,
    { days: COMING_UP_DAYS },
  );
}

// `input` when it's loaded already (Today has it): the deadlines from transactions reuse it.
export async function loadComingUp(
  userId: string,
  {
    client = defaultClient,
    now = new Date(),
    days,
    input,
  }: { client?: PrismaClient; now?: Date; days: number; input?: DetectionInput },
): Promise<ComingUp> {
  const loaded = input ?? (await loadDetectionInput(userId, { client, now }));
  const deadlines = await listDeadlines(userId, {
    client,
    now,
    sources: DEADLINE_SOURCES.map((source) =>
      source === transactionDeadlines ? transactionDeadlinesFrom(loaded) : source,
    ),
  });
  return {
    asOf: loaded.asOf,
    input: loaded,
    bills: billsAhead(loaded, days),
    deposits: expectedIncome(loaded, addDays(loaded.asOf, days)).map(
      ({ merchant, date, amountCents }) => ({ merchant, date, amountCents }),
    ),
    // A rare bill is in the bills above: on Home's strip it's a bill, not a bill and a date as well.
    deadlines: deadlines.filter((d) => d.kind !== "bill"),
  };
}

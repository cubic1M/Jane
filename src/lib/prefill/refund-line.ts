import { CHECK_LOOKBACK_DAYS, WATCH_DAYS } from "@/config/outcomes";
import type { PrismaClient } from "@/generated/prisma/client";
import { loadCounting, onlyCountedRows } from "@/lib/account-copies";
import { addDays, isoDay } from "@/lib/dates";
import { dayLabel } from "@/lib/day-label";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { formatCents } from "@/lib/money";
import { localDate, timezoneOf } from "@/lib/today";
import { feeRefundKey, statementCoverage } from "@/lib/outcomes";
import type { CheckLine } from "@/lib/prefill/check-line";
import { feeKindOf } from "@/planning/bank-fees";
import { asWatch, feeRefundCredits, type FeeCreditBack, type OutcomeTx } from "@/planning/outcomes";

// What a bank-fees sheet marked "I sent it" says about the fee refund watch (src/planning/outcomes.ts,
// feeRefundCredits; the row is `finding:<id>:refund`, written by markDiyDone). Plain facts: which fee
// came back and when and for how much, or that none has, with the day Jane looks until. Never a promise,
// never "worked", and the amount only once a credit is in the person's own transactions. Reads the
// person's transactions; stores nothing, so it is the same for sample data and a real account.

const day = (iso: string) => dayLabel(iso, { year: true });
const DAYS_PER = 86_400_000;

// The rule that decides what came back, in words, from config.
export function refundRule(sentOn: string): string {
  return (
    `A credit counts when it is on the same account, dated on or after ${day(sentOn)} and within ` +
    `${WATCH_DAYS.fee_refund} days of it, and the bank-fee rules set it against one of the fees listed in ` +
    `the message: the kind of fee has to match and the amount has to fit. How old a listed fee is does not ` +
    `matter; a credit those rules would give to a newer fee the message did not list is not counted. Only ` +
    `the amount credited counts, once.`
  );
}

// "the overdraft fee of $34.00 from Oct 3, 2026".
const feeWords = (c: FeeCreditBack) =>
  `${feeKindOf({ description: "", pfc: c.feePfc }).replace(/^an? /, "the ")} of ${formatCents(c.feeCents)} from ${day(c.feeDate)}`;

const SHOWN_CREDITS = 3;

// What the saved figure was when the row was last decided (Held or lapsed): the sheet says it apart from
// what the statements show now, so the two never read as one number.
export type FrozenRefund = { cents: number; on: string; lapsed: boolean };

export function refundLine(
  credits: readonly FeeCreditBack[],
  {
    sentOn,
    today,
    expectedCents,
    coveredTo,
    frozen = null,
  }: {
    sentOn: string;
    today: string;
    expectedCents: number;
    coveredTo: string | null;
    frozen?: FrozenRefund | null;
  },
): string {
  const now = credits.reduce((sum, c) => sum + c.cents, 0);
  if (frozen?.lapsed) {
    return `The ${formatCents(frozen.cents)} counted earlier is no longer in your statements: they show ${formatCents(now)} set against these fees. It stopped counting on ${day(frozen.on)}.`;
  }
  if (credits.length > 0) {
    const total = credits.reduce((sum, c) => sum + c.cents, 0);
    const parts = credits
      .slice(0, SHOWN_CREDITS)
      .map(
        (c) =>
          `${formatCents(c.cents)} came back on ${day(c.creditDate)}, set against ${feeWords(c)}.`,
      );
    const more =
      credits.length > SHOWN_CREDITS
        ? ` ${credits.length - SHOWN_CREDITS} more ${credits.length - SHOWN_CREDITS === 1 ? "credit" : "credits"} came too.`
        : "";
    const apart =
      frozen && frozen.cents !== total
        ? ` The saved figure, ${formatCents(frozen.cents)}, was fixed on ${day(frozen.on)} and is not changed by later credits.`
        : "";
    return `${parts.join(" ")}${more} In all ${formatCents(total)} of the ${formatCents(expectedCents)} the message listed.${apart}`;
  }
  const reach = coveredTo && coveredTo < today ? ` Your statements reach ${day(coveredTo)}.` : "";
  const end = addDays(sentOn, WATCH_DAYS.fee_refund);
  if (today > end) {
    const short =
      coveredTo && coveredTo < end
        ? ` Your statements reach ${day(coveredTo)}, short of that.`
        : "";
    return `No credit set against these fees appeared in the ${WATCH_DAYS.fee_refund} days after ${day(sentOn)}.${short}`;
  }
  return `No credit set against these fees has appeared on this account since ${day(sentOn)}; credits are looked for until ${day(end)}.${reach}`;
}

type Options = { client?: PrismaClient; now?: Date };

// The done line's second sentence for a sent bank-fees message, or null when no watch was kept for it
// (a message marked sent before the watch existed, or one listing no fees).
export async function refundCheck(
  userId: string,
  findingId: string,
  { doneOn, today }: { doneOn: string; today: string },
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<CheckLine | null> {
  const db = scopedFor(userId, client);
  const row = await db.suggestionOutcomes.findFirst({
    where: { suggestionKey: feeRefundKey(findingId) },
    select: {
      watch: true,
      expectedCents: true,
      status: true,
      heldAt: true,
      lapsedAt: true,
      confirmedCents: true,
    },
  });
  const watch = asWatch(row?.watch);
  if (!row || watch?.kind !== "fee_refund") return null;
  // The account as the fee rules read it: every settled line from the oldest listed fee on, credits
  // too, and only the accounts counted (an account linked twice is read once).
  const fees = await db.transactions.findMany({
    where: { id: { in: watch.feeTxIds } },
    select: { date: true },
    orderBy: { date: "asc" },
    take: 1,
  });
  // From well before the oldest listed fee: a credit goes to the oldest fee still owing, so an older
  // open fee the message left out must be in the history the allocation runs over.
  const from = new Date((fees[0]?.date ?? now).getTime() - CHECK_LOOKBACK_DAYS * DAYS_PER);
  const counted = await onlyCountedRows(await loadCounting(db));
  const read = await db.transactions.findMany({
    where: { AND: [counted, { accountId: watch.accountId }], pending: false, date: { gte: from } },
    select: {
      id: true,
      date: true,
      amountCents: true,
      description: true,
      pfcDetailed: true,
      accountId: true,
    },
  });
  const txs: OutcomeTx[] = read.map((t) => ({
    id: t.id,
    date: isoDay(t.date),
    amountCents: t.amountCents,
    description: t.description,
    pfc: t.pfcDetailed,
    accountId: t.accountId,
  }));
  const coverage = await statementCoverage(
    userId,
    { transactions: txs.map((t) => ({ accountId: t.accountId ?? "", date: t.date })) },
    { client, now },
  );
  const credits = feeRefundCredits(watch, txs, doneOn);
  // After Held (or when it stopped counting) the saved figure is the row's, fixed on that day.
  const frozenOn = row.lapsedAt ?? row.heldAt;
  const frozen =
    frozenOn && row.confirmedCents !== null
      ? {
          cents: row.confirmedCents,
          on: localDate(frozenOn, await timezoneOf(userId, { client })),
          lapsed: row.status === "lapsed",
        }
      : null;
  return {
    line: refundLine(credits, {
      sentOn: doneOn,
      today,
      expectedCents: row.expectedCents,
      coveredTo: coverage[watch.accountId] ?? null,
      frozen,
    }),
    rule: refundRule(doneOn),
  };
}

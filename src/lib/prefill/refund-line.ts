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

// The short rule under the result (the whole rule is behind "How Jane checks").
export const refundShort = (sentOn: string) =>
  `Only a credit on this account on or after ${day(sentOn)}, set against a listed fee, counts.`;

// What the check has decided, as the row keeps it. The sheet says the ROW's figure, not a newer one the
// statements might show: the nightly check moves the row, and the sheet moves with it.
export type DecidedRefund = {
  status: string;
  confirmedCents: number | null;
  verifiedOn: string | null;
  heldOn: string | null;
  lapsedOn: string | null;
  heldProof: string | null;
};

function creditsSentence(
  credits: readonly FeeCreditBack[],
  totalCents: number,
  expectedCents: number,
) {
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
  return `${parts.join(" ")}${more} In all ${formatCents(totalCents)} of the ${formatCents(expectedCents)} the message listed.`;
}

export function refundLine(
  credits: readonly FeeCreditBack[],
  {
    sentOn,
    today,
    expectedCents,
    coveredTo,
    decided = null,
  }: {
    sentOn: string;
    today: string;
    expectedCents: number;
    coveredTo: string | null;
    decided?: DecidedRefund | null;
  },
): string {
  const end = addDays(sentOn, WATCH_DAYS.fee_refund);
  const noneShort =
    coveredTo && coveredTo < end ? ` Your statements reach ${day(coveredTo)}, short of that.` : "";
  const noneOver = `No credit set against these fees appeared in the ${WATCH_DAYS.fee_refund} days after ${day(sentOn)}.${noneShort}`;
  if (decided) {
    if (decided.status === "lapsed") {
      return `${decided.heldProof ?? "The credit is no longer in your statements."} It stopped counting on ${day(decided.lapsedOn ?? sentOn)}.`;
    }
    if (decided.status === "not_seen") return noneOver;
    if (decided.status === "confirmed" || decided.status === "partial") {
      // The credits the check counted, and the figure it kept; Held says so with its day.
      const held = decided.heldOn
        ? ` Held on ${day(decided.heldOn)}: the credit was still there.`
        : "";
      // The ROW's figure is the total (it is what was saved, and the held run writes its credits with it).
      // The credits are listed only when they add up to it; otherwise the sheet says the total alone, so a
      // credit whose amount changed on a re-sync can never make the line and the saved figure disagree.
      const total = decided.confirmedCents ?? 0;
      const listed = credits.reduce((sum, c) => sum + c.cents, 0);
      const said =
        credits.length > 0 && listed === total
          ? creditsSentence(credits, total, expectedCents)
          : `${formatCents(total)} came back in all, of the ${formatCents(expectedCents)} the message listed.`;
      return `${said}${held}`;
    }
  }
  // An open row: described from the live transactions, as of the person's day and the statements' reach.
  if (credits.length > 0) {
    const total = credits.reduce((sum, c) => sum + c.cents, 0);
    return creditsSentence(credits, total, expectedCents);
  }
  const reach = coveredTo && coveredTo < today ? ` Your statements reach ${day(coveredTo)}.` : "";
  if (today > end) return noneOver;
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
      verifiedAt: true,
      heldAt: true,
      lapsedAt: true,
      confirmedCents: true,
      evidenceTxIds: true,
      heldProof: true,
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
  const live = feeRefundCredits(watch, txs, doneOn);
  const tz = await timezoneOf(userId, { client });
  const decided: DecidedRefund | null = ["confirmed", "partial", "not_seen", "lapsed"].includes(
    row.status,
  )
    ? {
        status: row.status,
        confirmedCents: row.confirmedCents,
        verifiedOn: row.verifiedAt ? localDate(row.verifiedAt, tz) : null,
        heldOn: row.heldAt ? localDate(row.heldAt, tz) : null,
        lapsedOn: row.lapsedAt ? localDate(row.lapsedAt, tz) : null,
        heldProof: row.heldProof,
      }
    : null;
  // A decided row shows the credits the check counted (its evidence), not ones it has not seen yet.
  const credits =
    decided && (decided.status === "confirmed" || decided.status === "partial")
      ? live.filter((c) => row.evidenceTxIds.includes(c.creditId))
      : live;
  return {
    line: refundLine(credits, {
      sentOn: doneOn,
      today,
      expectedCents: row.expectedCents,
      coveredTo: coverage[watch.accountId] ?? null,
      decided,
    }),
    short: refundShort(doneOn),
    rule: refundRule(doneOn),
  };
}

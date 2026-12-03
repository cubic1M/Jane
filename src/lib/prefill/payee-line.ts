import {
  CHECK_LOOKBACK_DAYS,
  LOWER_BILL_SHARE,
  REFUND_MIN_SHARE,
  WATCH_DAYS,
} from "@/config/outcomes";
import type { PrismaClient } from "@/generated/prisma/client";
import { loadCounting, onlyCountedRows } from "@/lib/account-copies";
import { addDays, isoDay } from "@/lib/dates";
import { dayLabel } from "@/lib/day-label";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { formatCents } from "@/lib/money";
import { FINDING_OUTCOME_PREFIX, statementCoverage } from "@/lib/outcomes";
import type { CheckLine } from "@/lib/prefill/check-line";
import { localDate, timezoneOf } from "@/lib/today";
import { asWatch, checksOn, verifyWatch, type OutcomeTx } from "@/planning/outcomes";

// What a done price-rise sheet (K1) and a done refund sheet (K2) say about the watch the person's own
// "I did it" already started (src/lib/outcomes.ts recordFindingDone: a `finding:<id>` row, bill_drops for a
// price rise, refund for a charge asked back). Plain facts, never a promise and never "worked", and never
// that the message caused it: a bill that came in lower, a credit that came back, or that none has.
//
// The same ONE clock and the same rule as the cancel sheet (src/lib/prefill/check-line.ts): once the
// nightly check has decided the row the sheet says what the ROW says, with its day; only an open row is
// described from the live transactions, as of the person's own day (todayOf) and the statements' reach
// the nightly check uses (statementCoverage).

const pct = (share: number) => `${Math.round(share * 100)}%`;
const day = (iso: string) => dayLabel(iso, { year: true });

type Kind = "bill_drops" | "refund";

type Row = {
  watch: unknown;
  status: string;
  expectedCents: number;
  confirmedCents: number | null;
  verifiedAt: Date | null;
  heldAt: Date | null;
  lapsedAt: Date | null;
  proof: string | null;
  heldProof: string | null;
  evidenceTxIds: string[];
  heldEvidenceTxIds: string[];
};

const DECIDED = ["confirmed", "partial", "not_seen", "lapsed"];

export function billRule(doneOn: string): { short: string; rule: string } {
  return {
    short: `Only a bill after ${day(doneOn)} that is more than ${pct(1 - LOWER_BILL_SHARE)} lower than the one before counts.`,
    rule:
      `A bill from the same company counts as lower when it is dated after ${day(doneOn)} and comes in more ` +
      `than ${pct(1 - LOWER_BILL_SHARE)} under the bill before. Jane cannot tell why a bill changed.`,
  };
}
export function creditRule(doneOn: string): { short: string; rule: string } {
  return {
    short: `Only a credit from the same company on or after ${day(doneOn)} counts.`,
    rule:
      `A credit counts when it is from the same company, dated on or after ${day(doneOn)}, and is at ` +
      `least ${pct(REFUND_MIN_SHARE)} of the amount asked for. Jane looks for one for ${WATCH_DAYS.refund} days ` +
      `and cannot tell why it came.`,
  };
}

type Tx = { date: string; amountCents: number };

// The line for an open row, from what verifyWatch finds in the live transactions.
export function openBillLine(
  who: string,
  {
    doneOn,
    before,
    lower,
    still,
    dueOn,
    over,
  }: {
    doneOn: string;
    before: number;
    lower: Tx | null;
    still: Tx[];
    dueOn: string | null;
    over: boolean;
  },
): string {
  const name = who;
  if (lower) {
    return `${name} billed ${formatCents(lower.amountCents)} on ${day(lower.date)}, under the ${formatCents(before)} before.`;
  }
  if (still.length > 0) {
    const first = still[0];
    // Said by what it is, not as "the same price": a bill can be higher, or lower by too little.
    const against =
      first.amountCents >= before
        ? `not lower than the ${formatCents(before)} before`
        : `less than ${pct(1 - LOWER_BILL_SHARE)} lower than the ${formatCents(before)} before`;
    return `${name} billed ${formatCents(first.amountCents)} on ${day(first.date)}, ${against}.${still.length > 1 ? ` ${still.length - 1} more bill${still.length > 2 ? "s" : ""} since, none lower enough.` : ""}`;
  }
  if (over)
    return `No lower bill from ${name} came in the ${WATCH_DAYS.bill_drops} days after ${day(doneOn)}.`;
  return `Too early to tell. No lower bill from ${name} since ${day(doneOn)}${dueOn ? `; the next is due about ${day(dueOn)}` : ""}.`;
}

export function openRefundLine(
  who: string,
  { doneOn, credits, until, over }: { doneOn: string; credits: Tx[]; until: string; over: boolean },
): string {
  if (credits.length > 0) {
    const total = credits.reduce((sum, c) => sum - c.amountCents, 0);
    const last = [...credits].sort((a, b) => a.date.localeCompare(b.date)).at(-1)!;
    return `${formatCents(total)} came back from ${who}, the latest on ${day(last.date)}.`;
  }
  if (over)
    return `No refund from ${who} appeared in the ${WATCH_DAYS.refund} days after ${day(doneOn)}.`;
  return `No refund from ${who} has appeared since ${day(doneOn)}; one is looked for until ${day(until)}.`;
}

type Options = { client?: PrismaClient; now?: Date };

async function readTxs(userId: string, doneOn: string, client: PrismaClient): Promise<OutcomeTx[]> {
  const db = scopedFor(userId, client);
  const counted = await onlyCountedRows(await loadCounting(db));
  const read = await db.transactions.findMany({
    where: {
      ...counted,
      pending: false,
      date: { gte: new Date(`${addDays(doneOn, -CHECK_LOOKBACK_DAYS)}T00:00:00Z`) },
    },
    select: {
      id: true,
      date: true,
      amountCents: true,
      description: true,
      pfcDetailed: true,
      accountId: true,
    },
  });
  return read.map((t) => ({
    id: t.id,
    date: isoDay(t.date),
    amountCents: t.amountCents,
    description: t.description,
    pfc: t.pfcDetailed,
    accountId: t.accountId,
  }));
}

// The done line's second sentence for a price rise (bill_drops) or a refund request (refund), or null
// when the finding's own row holds no such watch (a trial finding marked done before this existed has no
// watch at all: watchOfFinding gives a trial none, its evidence has no frequency; nothing is said).
export async function payeeCheck(
  userId: string,
  findingId: string,
  kind: Kind,
  { doneOn, who, today }: { doneOn: string; who: string | null; today: string },
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<CheckLine | null> {
  const db = scopedFor(userId, client);
  const row: Row | null = await db.suggestionOutcomes.findFirst({
    where: { suggestionKey: `${FINDING_OUTCOME_PREFIX}${findingId}` },
    select: {
      watch: true,
      status: true,
      expectedCents: true,
      confirmedCents: true,
      verifiedAt: true,
      heldAt: true,
      lapsedAt: true,
      proof: true,
      heldProof: true,
      evidenceTxIds: true,
      heldEvidenceTxIds: true,
    },
  });
  const watch = asWatch(row?.watch);
  if (!row || !watch || watch.kind !== kind) return null;
  const name = who ?? "the company";
  const rules = kind === "bill_drops" ? billRule(doneOn) : creditRule(doneOn);
  const asOf = ` As of ${day(today)}.`;
  const tz = await timezoneOf(userId, { client });

  // The nightly check has decided: the row's own state, with its day.
  if (DECIDED.includes(row.status)) {
    const ids = row.status === "lapsed" ? row.heldEvidenceTxIds : row.evidenceTxIds;
    const found = ids.length
      ? await db.transactions.findMany({
          where: { id: { in: ids } },
          select: { date: true, amountCents: true },
        })
      : [];
    const txs = found.map((t) => ({ date: isoDay(t.date), amountCents: t.amountCents }));
    const checked = row.verifiedAt ? ` Checked on ${day(localDate(row.verifiedAt, tz))}.` : "";
    const held = row.heldAt ? ` Held on ${day(localDate(row.heldAt, tz))}: still so then.` : "";
    let line: string;
    if (row.status === "lapsed") {
      line = `${row.heldProof ?? "It stopped counting."}${row.lapsedAt ? ` It stopped counting on ${day(localDate(row.lapsedAt, tz))}.` : ""}`;
    } else if (kind === "bill_drops") {
      const before = watch.kind === "bill_drops" ? (watch.payees[0]?.beforeCents ?? 0) : 0;
      line =
        row.status === "not_seen"
          ? openBillLine(name, { doneOn, before, lower: null, still: txs, dueOn: null, over: true })
          : openBillLine(name, {
              doneOn,
              before,
              lower: txs[0] ?? null,
              still: [],
              dueOn: null,
              over: false,
            });
    } else if (row.status === "not_seen") {
      line = openRefundLine(name, { doneOn, credits: [], until: doneOn, over: true });
    } else {
      line = `${formatCents(row.confirmedCents ?? 0)} came back from ${name}${
        txs[0]
          ? `, the latest on ${day(
              txs
                .map((t) => t.date)
                .sort()
                .at(-1)!,
            )}`
          : ""
      }.`;
    }
    return {
      line: `${line}${row.status === "not_seen" || row.status === "lapsed" ? "" : checked}${held}${asOf}`,
      ...rules,
    };
  }

  // An open row: the live transactions, as of the person's day and the statements' reach.
  const txs = await readTxs(userId, doneOn, client);
  const coveredThrough = await statementCoverage(
    userId,
    { transactions: txs.map((t) => ({ accountId: t.accountId ?? "", date: t.date })) },
    { client, now },
  );
  const check = verifyWatch(
    watch as never,
    { startedOn: doneOn, asOf: today, expectedCents: row.expectedCents, coveredThrough },
    txs,
  );
  const byId = new Map(txs.map((t) => [t.id, t]));
  if (kind === "bill_drops" && watch.kind === "bill_drops") {
    const before = watch.payees[0]?.beforeCents ?? 0;
    const evidence = (check.status === "waiting" ? [] : check.evidence).flatMap(
      (id) => byId.get(id) ?? [],
    );
    const over = today > addDays(doneOn, WATCH_DAYS.bill_drops);
    const due =
      check.status === "waiting"
        ? (checksOn(
            watch,
            doneOn,
            txs.filter((t) => t.amountCents > 0),
          )?.on ?? null)
        : null;
    const line = openBillLine(name, {
      doneOn,
      before,
      lower:
        check.status === "confirmed" || check.status === "partial" ? (evidence[0] ?? null) : null,
      still: check.status === "not_seen" ? evidence : [],
      dueOn: due,
      over: over && check.status === "not_seen" && evidence.length === 0,
    });
    return { line, ...rules };
  }
  const credits =
    check.status === "confirmed" || check.status === "partial"
      ? check.evidence.flatMap((id) => byId.get(id) ?? [])
      : [];
  const until = addDays(doneOn, WATCH_DAYS.refund);
  return {
    line: openRefundLine(name, { doneOn, credits, until, over: check.status === "not_seen" }),
    ...rules,
  };
}

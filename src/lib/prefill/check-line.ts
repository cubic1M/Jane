import {
  CHECK_LOOKBACK_DAYS,
  SAME_CHARGE_SHARE,
  STOP_GRACE_DAYS,
  WATCH_DAYS,
} from "@/config/outcomes";
import type { PrismaClient } from "@/generated/prisma/client";
import { addDays, isoDay } from "@/lib/dates";
import { dayLabel } from "@/lib/day-label";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { formatCents } from "@/lib/money";
import { loadCounting, onlyCountedRows } from "@/lib/account-copies";
import { FINDING_OUTCOME_PREFIX, statementCoverage } from "@/lib/outcomes";
import { billedVia } from "@/lib/prefill/load/billed-via";
import { asWatch, chargeFacts, type ChargeFact, type OutcomeTx } from "@/planning/outcomes";

// What a done cancel sheet says about the watch that already exists on the person's own "I did it"
// (src/lib/outcomes.ts recordFindingDone: a `finding:<id>` row watching the charge). Plain facts only,
// from the same predicates the nightly check uses (chargeFacts, src/planning/outcomes.ts): never a
// promise about what Jane will do, and never "worked" before the statements can show it. Reads the
// person's transactions; stores nothing, so it is the same for sample data and a real account.

export type CheckLine = { line: string; rule: string };

const pct = (share: number) => `${Math.round(share * 100)}%`;
const day = (iso: string) => dayLabel(iso, { year: true });

// The rule that decides "since", from config: the stream's own cadence plus the bank's grace days.
export function sinceRule(doneOn: string): string {
  return (
    `Jane counts a charge as coming back when it is dated after ${day(doneOn)} and is at least ` +
    `${pct(SAME_CHARGE_SHARE)} of the usual amount. It says none came only once a statement reaches ` +
    `${STOP_GRACE_DAYS} days past the day the next one was due, which it works out from how often ` +
    `the charge has come.`
  );
}

// The words for what the facts say. `who` is the company as the sheet names it (null: unknown), and
// `via` says the charge is billed through an app store, which bills many things on one line.
export function cancelLine(
  facts: readonly ChargeFact[],
  { doneOn, who, via }: { doneOn: string; who: string | null; via: "apple" | "google" | "direct" },
): string {
  const company = via === "apple" ? "Apple" : via === "google" ? "Google" : (who ?? "the company");
  const charged = facts.find((f) => f.state === "charged");
  if (charged && charged.state === "charged") {
    const base = `${company} charged ${formatCents(charged.tx.amountCents)} again on ${day(charged.tx.date)}.`;
    return via === "direct"
      ? base
      : `${base} ${company} bills several things on one line, so this may not be the same one.`;
  }
  const open = facts.find((f) => f.state === "too_early");
  if (open && open.state === "too_early") {
    // A yearly plan: nothing to compare for months.
    if (open.due > addDays(doneOn, WATCH_DAYS.charge_stops)) {
      return `${company} bills about once a year; the next charge is due about ${day(open.due)}, so there is nothing to compare for now.`;
    }
    const reach =
      open.coveredTo && open.coveredTo < open.readyOn
        ? ` Your statements reach ${day(open.coveredTo)}.`
        : "";
    return `Too early to tell. The next charge from ${company} was due about ${day(open.due)}; a statement from ${day(open.readyOn)} or later can show it.${reach}`;
  }
  if (facts.length > 0 && facts.every((f) => f.state === "none_since")) {
    return `No charge from ${company} since ${day(doneOn)}.`;
  }
  return "Jane has no earlier charge to compare this with, so it cannot say either way.";
}

type Options = { client?: PrismaClient; now?: Date };

// The done line's second sentence for a cancel sheet, or null when the person has not marked it done.
export async function cancelCheck(
  userId: string,
  findingId: string,
  { doneOn, who, today }: { doneOn: string; who: string | null; today: string },
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<CheckLine> {
  const db = scopedFor(userId, client);
  const row = await db.suggestionOutcomes.findFirst({
    where: { suggestionKey: `${FINDING_OUTCOME_PREFIX}${findingId}` },
    select: { watch: true },
  });
  const watch = asWatch(row?.watch);
  const rule = sinceRule(doneOn);
  if (!watch || watch.kind !== "charge_stops") {
    return {
      line: cancelLine([], { doneOn, who, via: "direct" }),
      rule,
    };
  }
  // Only the accounts counted (an account linked twice is read once), and every settled line, credits
  // too: statements reach as far as the account's newest line, whatever its sign.
  const counted = await onlyCountedRows(await loadCounting(db));
  const read = await db.transactions.findMany({
    where: {
      ...counted,
      pending: false,
      date: { gte: new Date(`${addDays(doneOn, -CHECK_LOOKBACK_DAYS)}T00:00:00Z`) },
    },
    select: { id: true, date: true, amountCents: true, description: true, accountId: true },
  });
  const all: OutcomeTx[] = read.map((t) => ({ ...t, date: isoDay(t.date), pfc: null }));
  const txs = all.filter((t) => t.amountCents > 0);
  const coveredThrough = await statementCoverage(
    userId,
    { transactions: all.map((t) => ({ accountId: t.accountId ?? "", date: t.date })) },
    { client, now },
  );
  const facts = chargeFacts(watch, { startedOn: doneOn, asOf: today, coveredThrough }, txs);
  const via = billedVia(watch.payees[0]?.description ?? null);
  return { line: cancelLine(facts, { doneOn, who, via }), rule };
}

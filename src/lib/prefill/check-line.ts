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
import { localDate, timezoneOf } from "@/lib/today";
import { asWatch, chargeFacts, type ChargeFact, type OutcomeTx } from "@/planning/outcomes";

// What a done cancel sheet says about the watch that already exists on the person's own "I did it"
// (src/lib/outcomes.ts recordFindingDone: a `finding:<id>` row watching the charge). Plain facts only,
// never a promise about what Jane will do and never "worked" before the statements can show it. Reads
// the person's transactions; stores nothing, so it is the same for sample data and a real account.
//
// ONE clock, ONE answer: once the nightly check has decided the row (verified, partial, not seen, held,
// lapsed) the sheet says what the ROW says, with its day; only an open row is described from the live
// transactions, and then with the same "as of" day and statement-coverage rule the nightly check uses
// (the person's own day: todayOf, statementCoverage). The sheet's line and the check never contradict.

// `short` is the one sentence under the result; `rule` is the full rule, behind "How Jane checks".
export type CheckLine = { line: string; short: string; rule: string };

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
export const sinceShort = (doneOn: string) =>
  `Only a charge after ${day(doneOn)} that is at least ${pct(SAME_CHARGE_SHARE)} of the usual amount counts.`;

type Via = "apple" | "google" | "direct";

// An app store bills many things on one line, so the facts are for ONE line: name it as the person's
// statement shows it, hedged.
const lineName = (descriptor: string | null) => {
  const clean = (descriptor ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return clean ? `the line your statement shows as “${clean}”` : "that line of your statement";
};
const HEDGE = "That line bills several things, so it may not be this subscription.";

// The words for what the facts say. `who` is the company as the sheet names it (null: unknown); `via`
// says the charge is billed through an app store; `descriptor` is the statement's own line for it.
export function cancelLine(
  facts: readonly ChargeFact[],
  {
    doneOn,
    who,
    via,
    descriptor = null,
  }: { doneOn: string; who: string | null; via: Via; descriptor?: string | null },
): string {
  const store = via !== "direct";
  const company = who ?? "the company";
  const line = lineName(descriptor);
  const charged = facts.find((f) => f.state === "charged");
  if (charged && charged.state === "charged") {
    return store
      ? `A charge of ${formatCents(charged.tx.amountCents)} came on ${day(charged.tx.date)} on ${line}. ${HEDGE}`
      : `${company} charged ${formatCents(charged.tx.amountCents)} again on ${day(charged.tx.date)}.`;
  }
  // A smaller charge from the same payee after the done day does not move the result, but it is said.
  const smaller = facts.flatMap((f) =>
    (f.state === "none_since" || f.state === "too_early") && f.smaller ? [f] : [],
  )[0];
  const small = smaller?.smaller ?? null;
  const under =
    small && smaller
      ? store
        ? ` A charge of ${formatCents(small.amountCents)} came on ${day(small.date)} on ${line}, well under the usual ${formatCents(smaller.usualCents)}.`
        : ` ${company} charged ${formatCents(small.amountCents)} on ${day(small.date)}, well under the usual ${formatCents(smaller.usualCents)}.`
      : "";
  const open = facts.find((f) => f.state === "too_early");
  if (open && open.state === "too_early") {
    // A yearly plan: nothing to compare for months.
    if (open.due > addDays(doneOn, WATCH_DAYS.charge_stops)) {
      return `${store ? `The charge on ${line}` : company} bills about once a year; the next charge is due about ${day(open.due)}, so there is nothing to compare for now.`;
    }
    const reach =
      open.coveredTo && open.coveredTo < open.readyOn
        ? ` Your statements reach ${day(open.coveredTo)}.`
        : "";
    const next = store
      ? `The next charge on ${line} was due about ${day(open.due)}`
      : `The next charge from ${company} was due about ${day(open.due)}`;
    return `Too early to tell. ${next}; a statement from ${day(open.readyOn)} or later can show it.${reach}${under}`;
  }
  if (facts.length > 0 && facts.every((f) => f.state === "none_since")) {
    if (store) {
      return under
        ? `No charge of the usual size since ${day(doneOn)} on ${line}.${under} ${HEDGE}`
        : `No charge since ${day(doneOn)} on ${line}. ${HEDGE}`;
    }
    return under
      ? `No charge of the usual size from ${company} since ${day(doneOn)}.${under}`
      : `No charge from ${company} since ${day(doneOn)}.`;
  }
  return "Jane has no earlier charge to compare this with, so it cannot say either way.";
}

// What the nightly check decided, in the same words and with its day (the row's own proof). `charge` is
// the line that came back, when the row names one.
type DecidedRow = {
  status: string;
  verifiedOn: string | null;
  heldOn: string | null;
  lapsedOn: string | null;
  proof: string | null;
  heldProof: string | null;
};
export function decidedLine(
  row: DecidedRow,
  {
    doneOn,
    who,
    via,
    descriptor,
    charge,
    multi = false,
    today = null,
  }: {
    doneOn: string;
    who: string | null;
    via: Via;
    descriptor: string | null;
    charge: { date: string; amountCents: number } | null;
    // The watch covers several payees (a duplicate pair): a partial row must not read as a full stop.
    multi?: boolean;
    // The day the line is read: a charge that comes after the row was decided is shown nowhere until the
    // next check, so the line says as of when it is true.
    today?: string | null;
  },
): string {
  const store = via !== "direct";
  const company = who ?? "the company";
  const line = lineName(descriptor);
  if (multi && row.status === "partial") {
    return `Some of these charges stopped and at least one did not${row.proof ? `: ${row.proof}` : "."}`;
  }
  const came = charge
    ? store
      ? `A charge of ${formatCents(charge.amountCents)} came on ${day(charge.date)} on ${line}. ${HEDGE}`
      : `${company} charged ${formatCents(charge.amountCents)} again on ${day(charge.date)}.`
    : null;
  if (row.status === "lapsed") {
    return (
      came ??
      `It stopped counting on ${day(row.lapsedOn ?? doneOn)}: ${row.heldProof ?? "the charge came back."}`
    );
  }
  if (row.status === "not_seen") {
    return came ?? `The check found nothing to compare${row.proof ? `: ${row.proof}` : "."}`;
  }
  // Verified, partial or held: none since, as the check found it.
  const head = store
    ? `No charge since ${day(doneOn)} on ${line}.`
    : `No charge from ${company} since ${day(doneOn)}.`;
  const checked = row.verifiedOn
    ? ` Checked on ${day(row.verifiedOn)}${row.proof ? `: ${row.proof}` : "."}`
    : "";
  const held = row.heldOn ? ` Still none on ${day(row.heldOn)}.` : "";
  const asOf = today ? ` As of ${day(today)}.` : "";
  return `${head}${checked}${held}${store ? ` ${HEDGE}` : ""}${asOf}`;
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
    select: {
      watch: true,
      status: true,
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
  const rule = sinceRule(doneOn);
  const short = sinceShort(doneOn);
  if (!watch || watch.kind !== "charge_stops") {
    return { line: cancelLine([], { doneOn, who, via: "direct" }), short, rule };
  }
  const descriptor = watch.payees[0]?.description ?? null;
  const via = billedVia(descriptor);
  // The nightly check has decided: say what the row says, with its day.
  if (row && ["confirmed", "partial", "not_seen", "lapsed"].includes(row.status)) {
    const tz = await timezoneOf(userId, { client });
    const ids = row.status === "lapsed" ? row.heldEvidenceTxIds : row.evidenceTxIds;
    const tx =
      ids.length > 0
        ? await db.transactions.findFirst({
            where: { id: { in: ids } },
            select: { date: true, amountCents: true },
          })
        : null;
    const charge =
      tx && tx.amountCents > 0 && row.status !== "confirmed" && row.status !== "partial"
        ? { date: isoDay(tx.date), amountCents: tx.amountCents }
        : null;
    return {
      line: decidedLine(
        {
          status: row.status,
          verifiedOn: row.verifiedAt ? localDate(row.verifiedAt, tz) : null,
          heldOn: row.heldAt ? localDate(row.heldAt, tz) : null,
          lapsedOn: row.lapsedAt ? localDate(row.lapsedAt, tz) : null,
          proof: row.proof,
          heldProof: row.heldProof,
        },
        { doneOn, who, via, descriptor, charge, multi: watch.payees.length > 1, today },
      ),
      short,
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
  return { line: cancelLine(facts, { doneOn, who, via, descriptor }), short, rule };
}

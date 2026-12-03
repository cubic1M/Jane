import { TRIAL_ID_PREFIX } from "@/config/trial";
import { adviceMode } from "@/lib/advice-mode";
import {
  CHAT_CRON_LIMIT,
  CHAT_HISTORY_HOURS,
  CHAT_SOURCE_MONTHLY_LIMITS,
  CHAT_TYPING_PAUSE_MINUTES,
} from "@/config/agent-chat";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { refreshDebts } from "@/lib/debt-refresh";
import { scopedFor } from "@/lib/db-scoped";
import { loadDetectionInput } from "@/detection/input";
import { policiesFromPayments } from "@/lib/found-policies";
import { dataStamp } from "@/lib/data-stamp";
import { log } from "@/lib/log";
import { runPaycheckPlan } from "@/lib/money-movement/paycheck";
import { settleTransfers } from "@/lib/money-movement/transfers";
import { runBillPay } from "@/lib/money-movement/bill-pay";
import { healthFor } from "@/lib/health-score";
import { monthlyReportFor } from "@/lib/monthly-report";
import { runLeanCheck } from "@/lib/lean-plan";
import { checkResults } from "@/lib/worked";
import { verifyOutcomes } from "@/lib/outcomes";
import { backfillFeeRefundWatches } from "@/lib/prefill/fee-watch-backfill";
import { runBooksCheck } from "@/lib/books";
import { runMonthClose } from "@/lib/month-close";
import { runSteadyPay } from "@/lib/steady-pay";
import { loadYearPlan } from "@/lib/year-plan";
import { runPlanUpkeep } from "@/lib/plan-upkeep";
import { runTaxAutopilotSafely } from "@/lib/tax-autopilot";
import { gather, plan, type BrainSettings } from "./brain";
import { freshStartAfter } from "./fresh-start";
import { BUNDLED_UNTIL, closeSettled, postMessages } from "./messages";
import { queueChatNotificationsSafely } from "./notify";
import { inQuietHours, localMonthStart, personIsThere } from "./quiet-hours";
import { listPreferences, postingOf } from "./preferences";
import { scanSuggestions } from "@/lib/suggestions";
import { loadSnapshot } from "./snapshot";
import { saveSnapshot } from "./snapshot-store";
import type { Trigger } from "./sources";
import { withReadCache } from "@/lib/read-cache";
import { systemDb } from "@/lib/system-db";

// Runs Jane's brain for one person (spec step 82): loads what it looks at with the
// existing loaders, reads what Jane already said, asks the brain what to say and posts it.
// Called after a bank or demo-bank sync, after a CSV import, by the daily job, and when the
// person opens the chat with nothing posted yet today.

// early: the first run of a first scan, before its suggestions are in.
type Options = { client?: PrismaClient; now?: Date; trigger?: Trigger; early?: boolean };

const HOUR_MS = 60 * 60 * 1000;

// Jane's run reads the person's facts from many sectors, several of them more than once: with a
// read cache for the run, each once until something changes (src/lib/read-cache.ts).
export async function runJaneAgent(
  userId: string,
  options: Options = {},
): Promise<{ posted: number }> {
  return withReadCache(options.client ?? defaultClient, (client) =>
    runJaneAgentWork(userId, { ...options, client }),
  );
}

async function runJaneAgentWork(
  userId: string,
  { client = defaultClient, now = new Date(), trigger = "sync", early = false }: Options = {},
): Promise<{ posted: number }> {
  // The person's timezone, for quiet hours: users have their own helpers, so read by id.
  const user = await scopedFor(userId, client).me.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  if (!user) return { posted: 0 };
  // Nothing to say in quiet hours, so nothing to load, unless the person is looking.
  if (!personIsThere(trigger) && inQuietHours(now, user.timezone)) return { posted: 0 };
  // Spec step 92: never interrupt. While they're chatting, Jane's own messages wait.
  if (await chatting(userId, { client, now })) return { posted: 0 };
  // A run takes a while (the upkeep below, the bank data): what they typed meanwhile counts too.
  const typedAtStart = await typedCount(userId, client);

  // The first run of a first scan (`early`) is only for the first brief: it must reach the
  // person inside the host's 60 seconds, so it skips everything Jane keeps current on its own.
  // The scan's last run does all of it.
  // Spec step 101: what autopilot keeps up to date by itself, before Jane looks.
  if (!early) {
    await runPlanUpkeep(userId, { client, now }).catch((error) =>
      log.error("Plan upkeep failed", { userId, error: String(error) }),
    );
    // Loans and debt (spec Phase Y): what Jane keeps current on its own, before it looks.
    await refreshDebts(userId, { client, now });
  }
  // The stamp from before the bank data is read: a change during the run makes the saved copy
  // old at once.
  const stamp = await dataStamp(userId, client);
  // The bank data, loaded once for what follows.
  // (The early run's light snapshot reads none of it.)
  const input = early ? undefined : await loadDetectionInput(userId, { client, now });
  // What Jane keeps current on its own, before it looks. These don't depend on each other
  // (except money moving, which runs in order), so they run together: a new person's first
  // run waits on all of it.
  const safely = (what: string, run: () => Promise<unknown>) =>
    run().catch((error) => log.error(`${what} failed`, { userId, error: String(error) }));
  // The first brief's safe to spend caps goals at what the year plan has room for
  // (src/lib/home.ts), as the hub does a moment later. Someone who starts with goals (a sample
  // person) gets the plan kept first, or the brief said "short by $920.96" while the hub said
  // $1,182 safe (phone walk). Nobody else has goals at their first scan, so it costs nothing.
  if (early) {
    const db = scopedFor(userId, client);
    const [goals, plans] = await Promise.all([db.savingsGoals.count(), db.yearPlans.count()]);
    if (goals > 0 && plans === 0)
      await safely("Year plan", () => loadYearPlan(userId, { client, now, keep: true }));
  }
  if (!early)
    await Promise.all([
      // Spec step 99: insurance found from payments joins the profile (as found) by itself.
      safely("Finding policies from payments", () =>
        policiesFromPayments(userId, { client, now, input }),
      ),
      // Spec steps 144–145: transfers whose day came have gone through, a new paycheck gets its
      // plan (moved by itself where autopilot allows), then bills due soon are scheduled.
      (async () => {
        await safely("Settling transfers", () => settleTransfers(userId, { client, now }));
        await safely("Paycheck plan", () => runPaycheckPlan(userId, { client, now, input }));
        await safely("Bill pay", () => runBillPay(userId, { client, now, input }));
      })(),
      // Spec steps 146 and 148: this month's score, kept; then last month's report, once.
      (async () => {
        await safely("Health score", () => healthFor(userId, { client, now, input, keep: true }));
        await safely("Monthly report", () => monthlyReportFor(userId, { client, now }));
      })(),
      // Spec step 205: the year's plan, re-planned from what happened and kept.
      safely("Year plan", () => loadYearPlan(userId, { client, now, input, keep: true })),
      // Spec step 238: balances against transactions, duplicate links, stale or broken links.
      safely("Books check", () => runBooksCheck(userId, { client, now })),
      // Spec step 240: deposits from uneven income set aside and swept; the month's steady paycheck.
      safely("Steady paycheck", () => runSteadyPay(userId, { client, now, input })),
      // Spec step 207: finished actions checked against the transactions; a saving that never
      // showed up is marked and stops counting.
      safely("Checking results", () => checkResults(userId, { client, now, input })),
      // The verified savings record: suggestions the person acted on, against their transactions.
      (async () => {
        // A bank-fees request marked sent before the watch existed gets its watch first (once, from the
        // day it was marked); the count goes to the ops log.
        await safely("Fee refund watches", async () => {
          const counts = await backfillFeeRefundWatches(userId, { client, now });
          if (
            counts.created + counts.skippedNoFees + counts.skippedTooOld + counts.skippedOverlap >
            0
          ) {
            log.info("Fee refund watches backfilled", { userId, ...counts });
          }
        });
        await safely("Checking outcomes", () => verifyOutcomes(userId, { client, now, input }));
      })(),
      // Spec step 204: a paycheck that hasn't come in gets one question; pay back ends the plan.
      safely("Lean check", () => runLeanCheck(userId, { client, now, input })),
      // Taxes (spec steps 123–127): what Jane sets up on its own, at the person's level.
      runTaxAutopilotSafely(userId, { client, now }),
    ]);
  // Spec step 244: last month closed once the books are checked and its report is made.
  if (!early) await safely("Monthly close", () => runMonthClose(userId, { client, now }));
  // Spec step 265: a first chat leads with suggestions, so a person Jane has said nothing to
  // yet is scanned now rather than at tonight's run.
  if ((await scopedFor(userId, client).janeMessages.count()) === 0) {
    await safely("The first scan for suggestions", () => scanSuggestions(userId, { client, now }));
  }
  const snapshot = await loadSnapshot(userId, { client, now, input, light: early });
  // Kept for the chat: its first question reads this instead of building it. Never the early
  // run's light one: the scan's last run keeps the whole thing.
  if (!early)
    await safely("Saving the snapshot", () =>
      saveSnapshot(userId, snapshot, { client, now, stamp }),
    );
  if (!snapshot) return { posted: 0 };
  // Spec step 265: the day's brief leads with suggestions, so the first run of a first scan
  // (`early`, before the suggestions are in) posts nothing until there are some: never the old
  // brief first, with the "still going through your accounts" hello after it. The scan's last
  // run posts whatever there is.
  if (early && (snapshot.suggestions ?? []).length === 0) return { posted: 0 };
  await closeSettled(userId, { client, now });

  // Spec step 184: the day as one agenda message, plus whatever is urgent, unless the person
  // wants things as they come.
  const posting = postingOf(await listPreferences(userId, { client }));
  const settings: BrainSettings = {
    trigger,
    agenda: posting === "daily",
    realAccount: !(await adviceMode(userId, { client })),
  };
  const db = scopedFor(userId, client);
  const keys = gather(snapshot, now, settings).map((c) => c.dedupeKey);
  // Spec step 273: what each monthly-limited source posted since the first of this month.
  const monthStart = localMonthStart(now, snapshot.timezone);
  // What Jane said before the last bank or file was removed was about data that's gone: it
  // neither uses up the day nor counts as said (./fresh-start.ts).
  const freshStart = await freshStartAfter(db);
  const since = (from: Date) =>
    freshStart && freshStart >= from ? { gt: freshStart } : { gte: from };
  const [seen, recent, ...monthly] = await Promise.all([
    keys.length === 0
      ? []
      : db.janeMessages.findMany({
          where: { dedupeKey: { in: keys }, createdAt: since(new Date(0)) },
          select: { dedupeKey: true, snoozedUntil: true },
        }),
    db.janeMessages.findMany({
      where: {
        createdAt: since(new Date(now.getTime() - CHAT_HISTORY_HOURS * HOUR_MS)),
        // Findings behind a bundle (spec step 92) don't count toward the day.
        OR: [{ snoozedUntil: null }, { snoozedUntil: { not: BUNDLED_UNTIL } }],
      },
      select: { kind: true, dedupeKey: true, createdAt: true },
    }),
    ...Object.keys(CHAT_SOURCE_MONTHLY_LIMITS).map((source) =>
      db.janeMessages.count({
        where: {
          dedupeKey: { startsWith: `${source}:` },
          kind: { in: ["decision", "done", "heads_up"] },
          // A line folded into the day's agenda (or behind a bundle) was said too.
          createdAt: since(monthStart),
        },
      }),
    ),
  ]);
  const thisMonth = Object.fromEntries(
    Object.keys(CHAT_SOURCE_MONTHLY_LIMITS).map((source, i) => [source, monthly[i] as number]),
  );
  const planned = plan(
    snapshot,
    {
      recent,
      thisMonth,
      seenKeys: seen.map((s) => s.dedupeKey),
      // Spec step 83: what the person said "Not now" to, and until when.
      snoozed: seen.flatMap((s) =>
        s.snoozedUntil ? [{ dedupeKey: s.dedupeKey, until: s.snoozedUntil }] : [],
      ),
    },
    now,
    settings,
  );
  // They started typing while this run worked: Jane's own messages wait for the next run, so
  // none lands after Jane's answer to what they just asked.
  if ((await typedCount(userId, client)) > typedAtStart) return { posted: 0 };
  const posted = await postMessages(userId, planned, { client, now, freshStart });
  // What's important goes out as a notification, unless the person is looking (spec step 85).
  await queueChatNotificationsSafely(userId, { client, now, trigger });
  return { posted };
}

// Spec step 92: whether the person typed to Jane in the last CHAT_TYPING_PAUSE_MINUTES.
export async function chatting(
  userId: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<boolean> {
  const since = new Date(now.getTime() - CHAT_TYPING_PAUSE_MINUTES * 60_000);
  return (
    (await scopedFor(userId, client).janeMessages.count({
      // No upper bound: a run is often handed the moment it was asked for (a page's render),
      // and what they typed after that moment counts too (e2e/chat.spec.ts "cancel hulu").
      where: { kind: "user", createdAt: { gt: since } },
    })) > 0
  );
}

// How many messages the person has typed to Jane, ever: a run compares it at its start and end.
function typedCount(userId: string, client: PrismaClient): Promise<number> {
  return scopedFor(userId, client).janeMessages.count({ where: { kind: "user" } });
}

// Never lets Jane's chat fail what called it (a sync, an import): logs and moves on.
export async function runJaneAgentSafely(userId: string, options: Options = {}): Promise<void> {
  try {
    await runJaneAgent(userId, options);
  } catch (error) {
    log.error("Jane's chat run failed", { userId, error: String(error) });
  }
}

const CRON_RUN_KEY = "cron_run";

// Notes that the daily job has looked at this person (never fails the run).
async function markLooked(userId: string, client: PrismaClient, now: Date): Promise<void> {
  try {
    const value = { at: now.toISOString() };
    await scopedFor(userId, client).janePreferences.upsert({
      where: { userId_kind_key: { userId, kind: "system", key: CRON_RUN_KEY } },
      create: { userId, kind: "system", key: CRON_RUN_KEY, value, label: "Daily run" },
      update: { value },
    });
  } catch {
    // Only the order of tomorrow's run depends on it.
  }
}

// The daily job: everyone with accounts, the longest since Jane last posted to them first,
// at most CHAT_CRON_LIMIT a run. Quiet hours are left to runJaneAgent.
export async function runJaneAgentForAll({
  client = defaultClient,
  now = new Date(),
  limit = CHAT_CRON_LIMIT,
  run: runOne = runJaneAgent,
  budgetMs,
  clock = Date.now,
}: {
  client?: PrismaClient;
  now?: Date;
  limit?: number;
  run?: typeof runJaneAgent;
  // Stop once this much time has gone (debugger 10-31: the digest cron hit its 300 s limit
  // running up to 200 people's chat); who's left is the stalest tomorrow, so first.
  budgetMs?: number;
  clock?: () => number;
} = {}): Promise<{
  people: number;
  posted: number;
  failed: number;
}> {
  // A system job across all users: it reads ids and when Jane last posted, nothing else;
  // runJaneAgent scopes everything after to the one person.
  const users = await systemDb("Cron: finds who to run for, across people", client).user.findMany({
    // Not trial people: sample data, gone within hours, never in the daily runs.
    where: {
      deletedAt: null,
      accounts: { some: {} },
      NOT: { id: { startsWith: TRIAL_ID_PREFIX } },
    },
    select: {
      id: true,
      janeMessages: { select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
      // When this run last looked at them, whether or not it posted.
      janePreferences: {
        where: { kind: "system", key: CRON_RUN_KEY },
        select: { value: true },
        take: 1,
      },
    },
    orderBy: { id: "asc" },
  });
  // A run that posts nothing leaves the last message where it was, so ordering by it alone would
  // pick the same people first every day and never reach the rest: the later of the two counts.
  const last = (u: (typeof users)[number]) =>
    Math.max(
      u.janeMessages[0]?.createdAt.getTime() ?? 0,
      Date.parse(String((u.janePreferences?.[0]?.value as { at?: string } | undefined)?.at)) || 0,
    );
  const batch = [...users].sort((a, b) => last(a) - last(b)).slice(0, limit);

  const run = { people: 0, posted: 0, failed: 0 };
  const started = clock();
  for (const user of batch) {
    if (budgetMs !== undefined && clock() - started >= budgetMs) break;
    run.people += 1;
    try {
      run.posted += (await runOne(user.id, { client, now, trigger: "cron" })).posted;
    } catch (error) {
      run.failed += 1;
      log.error("Jane's daily chat run failed", { userId: user.id, error: String(error) });
    }
    await markLooked(user.id, client, now);
  }
  return run;
}

// The whole snapshot, built and kept for the chat: its first question reads this instead of
// building it. The first scan does it right after the first brief is out (the person is already
// reading), before the slow sector work.
export async function keepFullSnapshot(
  userId: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<void> {
  try {
    const stamp = await dataStamp(userId, client);
    const input = await loadDetectionInput(userId, { client, now });
    await saveSnapshot(userId, await loadSnapshot(userId, { client, now, input }), {
      client,
      now,
      stamp,
    });
  } catch (error) {
    log.error("Saving the snapshot failed", { userId, error: String(error) });
  }
}

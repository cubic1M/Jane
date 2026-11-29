import type { Holding, InvestmentTransaction, PlaidApi, TransactionStream } from "plaid";
import { log } from "@/lib/log";
import { recordOpsEvent } from "@/lib/ops-alerts";
import { scrub } from "@/lib/scrub";
import { rebuildPastBalances } from "@/lib/plaid/past-balances";
import { heldHistory, latestNotes, recordHistory, rescanDue } from "@/lib/plaid/history";
import { deleteRemoved } from "@/lib/plaid/reread-removals";
import { lockAccountRows, lockLiveItem } from "@/lib/plaid/live-item";
import { retryOnceOnAbort } from "@/lib/plaid/retry-write";
import { finishRead, type RereadResult } from "@/lib/plaid/reread-finish";
import { categorizeTransactions } from "@/categorize/categorize";
import { normalizeLiabilities } from "@/data-sources/plaid/liabilities";
import {
  PlaidDataSource,
  inDollars,
  normalizeAccount,
  toCents,
  type PlaidSync,
} from "@/data-sources/plaid/plaid-source";
import {
  normalizeHolding,
  normalizeInvestmentTransaction,
  normalizeSecurity,
  type NormalizedSecurity,
} from "@/data-sources/plaid/investments";
import { SYNCED_KINDS, type NormalizedAccount } from "@/data-sources/types";
import {
  INVESTMENT_HISTORY_DAYS,
  INVESTMENT_RESYNC_DAYS,
  INVESTMENT_TRANSACTIONS_PAGE,
} from "@/config/funds";
import { runDetection } from "@/detection/engine";
import { markCashIncome } from "@/categorize/cash-income";
import { reapplyRules } from "@/categorize/reapply";
import type { PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { decrypt } from "@/lib/crypto";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor, type PersonTx, type ScopedDb } from "@/lib/db-scoped";
import { Prisma } from "@/generated/prisma/client";
import { withReadCache } from "@/lib/read-cache";
import { enqueueJob, runJob } from "@/lib/jobs";
import {
  PlaidRequestError,
  plaid,
  plaidCall,
  plaidErrorCode,
  plaidInvestmentsEnabled,
} from "./client";
import { DEMO_OPTIONS } from "@/data-sources/demo/demo-options";
import type { DemoSwitch } from "@/data-sources/demo/demo-bank";
import type { DemoOrder } from "@/data-sources/demo/demo-holdings";
import { killed } from "@/config/kill-switches";
import { SIMULATED_PARTNER } from "@/config/brokerage";
import { HIDDEN_ITEM_STATUSES, SIGN_IN_PLAID_CODES, STALE_PENDING_DAYS } from "@/config/plaid";
import { touchedIds } from "./hangs-on";
import { LEGACY_PENDING_PREFIX, adoptLegacyPending } from "./legacy-pending";
import { confirmSwitches, switchOf } from "@/lib/agent/switch";
import { ensureDemoOptions } from "@/lib/compare";
import { policiesFromPayments } from "@/lib/found-policies";
import { ensureDemoPolicies } from "@/lib/insurance/profile";
import { ensureDemoBalanceHistory } from "./demo-history";
import { ensureDemoAssets } from "@/lib/plaid/demo-assets";
import { ensureDemoInvestingFacts } from "@/lib/plaid/demo-investing";
import { insuranceAfterSync } from "@/lib/insurance/daily";
import { demoPayoffs } from "@/lib/loan-applications";
import { confirmInsuranceSwitches } from "@/lib/insurance/switch";
import {
  demoExtrasOf,
  demoPlaidApi,
  ensureDemoSecondLogin,
  isDemoToken,
  isSecondLoginToken,
} from "./demo";
import { closeSettled } from "@/lib/jane-agent/messages";
import { keepFullSnapshot, runJaneAgentSafely } from "@/lib/jane-agent/run";
import { scanSuggestions } from "@/lib/suggestions";
import { recordArrivalsSafely, whatSetOffSync } from "@/lib/live/arrivals";
import { refreshWatchesSafely } from "@/lib/live/watches";
import { markScanDone } from "@/lib/scan";
import { phaseTimer } from "@/lib/trial-timing";
import { meteredClaude } from "@/lib/claude-budget";
import { freshSwitches } from "@/lib/ops-switches";
import { systemDb } from "@/lib/system-db";

// Brings one Plaid item up to date: accounts, transactions since the saved cursor
// (added, modified and removed), recurring streams, loans and card rates (Liabilities,
// when the item was linked with it), then detection and explanations,
// exactly as after a CSV import. Runs without a session (webhooks, the daily job), so it
// scopes every query to the item's owner.

export const ITEM_STATUS = {
  active: "active",
  // The bank needs the person to sign in again (Link update mode).
  loginRequired: "login_required",
  // A fuller link of the same bank took over its accounts (src/lib/plaid/replace.ts): never synced,
  // never shown, removed at Plaid.
  replaced: "replaced",
  // A link made for a replacement, kept (hidden, with its token) from its making until the move
  // turns it into the person's link; the nightly job removes one the move never reached.
  replacing: "replacing",
} as const;

// Rows written to one transaction at a time, so a long first read never holds one open for long.
const WRITE_CHUNK = 500;

// Why a sync failed, kept on the item so the person is told plainly: a sign-in needed marks it
// for Link's update mode; anything else (an outage, a rate limit that didn't pass) is recorded
// beside how old the data is. The founders' daily email counts both (src/lib/ops-alerts.ts): a
// connection breaking once, when it breaks. Never throws: the sync's own error is what the caller
// sees.
async function noteSyncFailure(
  db: ScopedDb,
  itemId: string,
  error: unknown,
  now: Date,
  client: PrismaClient,
) {
  const code = plaidErrorCode(error);
  try {
    if (code && SIGN_IN_PLAID_CODES.includes(code)) {
      const { count } = await db.plaidItems.updateMany({
        where: { id: itemId, status: { not: ITEM_STATUS.loginRequired } },
        data: { status: ITEM_STATUS.loginRequired },
      });
      if (count > 0) {
        await recordOpsEvent("bank_connection_broken", { code, userId: db.userId, client, now });
      }
      return;
    }
    await db.plaidItems.updateMany({
      where: { id: itemId },
      data: { lastErrorCode: code ?? "UNKNOWN", lastErrorAt: now },
    });
    await recordOpsEvent("plaid_sync_failed", {
      code: code ?? (error instanceof Error ? error.name.toUpperCase() : null),
      userId: db.userId,
      client,
      now,
    });
  } catch (saveError) {
    log.error("Saving why a Plaid sync failed failed", { itemId, error: String(saveError) });
  }
}

export type SyncResult = {
  accounts: number;
  added: number;
  updated: number;
  removed: number;
  firstSync: boolean;
  notReady?: boolean;
  // Plaid has only the first 30 days so far: the caller reads again (the webhook or the daily job will).
  historyPending?: boolean;
  recurring: "updated" | "unavailable";
  // "off" for items linked before Liabilities was asked for.
  liabilities: "updated" | "unavailable" | "off";
  // Investment and retirement balances (spec step 66) and holdings (step 128); "off" as
  // above.
  investments: "updated" | "unavailable" | "off";
};

type Options = {
  client?: PrismaClient;
  api?: PlaidApi;
  now?: Date;
  // The first scan of a bank someone is waiting on (a link, the sample person): Jane's
  // findings are posted right after detection, before the slower sector work, and again
  // after it. Other syncs run Jane once, at the end.
  progressive?: boolean;
  // Called once, on a first scan, as soon as accounts and transactions are saved: the chat can
  // open (the sample person's click waits for exactly this, then goes straight to the chat).
  onReady?: () => void;
};

// One write of a sync's rows: a transaction Postgres aborted for a deadlock or a serialization failure
// changed nothing, so it runs once more before the sync fails.
function writeOnce<T>(
  userId: string,
  run: (tx: PersonTx) => Promise<T>,
  client: PrismaClient,
): Promise<T> {
  return retryOnceOnAbort(() => personTransaction(userId, run, client));
}

export async function saveAccounts(
  db: ScopedDb,
  itemId: string,
  sync: { accounts: NormalizedAccount[] },
  client: PrismaClient,
) {
  // In the order of Plaid's account ids, whatever order Plaid lists them in: two syncs of one link then
  // take their row locks in the same order and cannot deadlock.
  const accounts = [...sync.accounts].sort((x, y) => x.ref.localeCompare(y.ref));
  if (accounts.length === 0) return new Map<string, string>();
  const userId = db.userId;
  const ids = await writeOnce(
    userId,
    async (tx) => {
      await lockLiveItem(tx, itemId);
      // Three statements however many accounts there are: the new ones, the figures of every one, the ids.
      await tx.account.createMany({
        data: accounts.map((account) => ({
          userId,
          source: "plaid" as const,
          itemId,
          plaidAccountId: account.ref,
          name: account.name,
          mask: account.mask,
          type: SYNCED_KINDS[account.kind].type,
          subtype: account.plaidSubtype ?? SYNCED_KINDS[account.kind].subtype,
          currentBalanceCents: account.currentBalanceCents,
        })),
        skipDuplicates: true,
      });
      await lockAccountRows(
        tx,
        userId,
        accounts.map((x) => x.ref),
      );
      await tx.$executeRaw`
        UPDATE accounts AS a SET name = v.name, mask = v.mask, current_balance_cents = v.balance,
          subtype = COALESCE(v.subtype, a.subtype), updated_at = now()
        FROM unnest(${accounts.map((x) => x.ref)}::text[], ${accounts.map((x) => x.name)}::text[], ${accounts.map((x) => x.mask)}::text[], ${accounts.map((x) => x.currentBalanceCents)}::int[], ${accounts.map((x) => x.plaidSubtype ?? null)}::text[]) AS v(ref, name, mask, balance, subtype)
        WHERE a.plaid_account_id = v.ref AND a.user_id = ${userId}`;
      const saved = await tx.account.findMany({
        where: { userId, plaidAccountId: { in: accounts.map((x) => x.ref) } },
        select: { id: true, plaidAccountId: true },
      });
      // An account whose Plaid id is another person's was skipped by createMany: raise, as the upsert it
      // replaces did (a unique violation), so the sync fails and rolls this back, never skips in silence.
      if (saved.length !== new Set(accounts.map((x) => x.ref)).size) {
        throw new Error("A bank account in this link belongs to another person");
      }
      return saved;
    },
    client,
  );
  const byRef = new Map(ids.map((r) => [r.plaidAccountId, r.id] as const));
  return new Map(
    accounts.flatMap((account) => {
      const id = byRef.get(account.ref);
      return id ? [[account.ref, id] as const] : [];
    }),
  );
}

// An optional read (recurring streams, loans and cards, investments) that Plaid refused or could
// not answer (a 502, a time-out) is skipped for this sync, not fatal to it: the accounts and
// transactions are saved, so the cursor must move. Anything that isn't Plaid's own failure is ours,
// and still stops the sync. Returns what to log.
function optionalFailure(error: unknown): string {
  if (!(error instanceof PlaidRequestError)) throw error;
  return error.code ?? (error.status ? `HTTP_${error.status}` : "NO_ANSWER");
}

async function saveTransactions(
  db: ScopedDb,
  accountIds: Map<string, string>,
  sync: PlaidSync,
  itemId: string,
  client: PrismaClient,
) {
  const userId = db.userId;
  const categorized = await categorizeTransactions(sync.transactions, db, {
    claude: meteredClaude(userId),
  });
  // A posted transaction replaces its pending one (Plaid's pending_transaction_id), whether or
  // not Plaid has listed the pending one as removed yet: never both, so nothing counts twice.
  // A category the person set on the pending one carries over. Inside one sync too: a charge
  // pending and posted since the last one can come as both, its removal in a later update (beta
  // accuracy), so the pending one isn't saved.
  const pendingOf = new Map(
    categorized.flatMap((t) =>
      t.pendingExternalId && !t.pending ? [[t.pendingExternalId, t.externalId] as const] : [],
    ),
  );
  const pendingRef = new Map(categorized.map((t) => [t.externalId, t.pendingExternalId ?? null]));
  const rows = categorized.flatMap((t) => {
    const accountId = accountIds.get(t.accountRef);
    if (!accountId || pendingOf.has(t.externalId)) return [];
    return [
      {
        plaidTransactionId: t.externalId,
        accountId,
        date: new Date(`${t.date}T00:00:00Z`),
        amountCents: t.amountCents,
        description: t.description,
        merchantName: t.merchantName,
        pfcPrimary: t.category?.primary ?? null,
        pfcDetailed: t.category?.detailed ?? null,
        categorySource: t.categorySource,
        pending: t.pending,
      },
    ];
  });

  // Every write below is inside a transaction that begins by taking the link's row lock and refusing
  // when the link was replaced meanwhile (lockLiveItem), so a sync and the move of the link's accounts
  // never write at the same time and a sync after the move writes nothing.
  type Changed = { row: (typeof rows)[number]; keepCategory: boolean };
  const writeChanged = async (tx: PersonTx, list: readonly Changed[]) => {
    for (const { row, keepCategory } of list) {
      const { plaidTransactionId, pfcPrimary, pfcDetailed, categorySource, ...rest } = row;
      await tx.transaction.updateMany({
        where: { userId, plaidTransactionId },
        data:
          keepCategory && categorySource !== "user"
            ? rest
            : { ...rest, pfcPrimary, pfcDetailed, categorySource },
      });
    }
  };
  // The pending ones go only once their posted rows are saved or updated, in the same transaction or a
  // later one: a save that fails leaves them, so the next sync (from the same cursor) can still carry a
  // category the person set across.
  const finish = async (tx: PersonTx, replacedIds: readonly string[]) => {
    if (replacedIds.length > 0)
      await tx.transaction.deleteMany({
        where: { userId, plaidTransactionId: { in: [...replacedIds] } },
      });
    // A kept pending row that nothing ever claimed is a ghost after STALE_PENDING_DAYS; one the person
    // has anything on is never deleted.
    const old = await tx.transaction.findMany({
      where: {
        userId,
        pending: true,
        plaidTransactionId: { startsWith: LEGACY_PENDING_PREFIX },
        accountId: { in: [...accountIds.values()] },
        date: { lt: new Date(Date.now() - STALE_PENDING_DAYS * 86_400_000) },
      },
      select: { id: true, categorySource: true, incomePlacement: true },
    });
    if (old.length > 0) {
      const touched = await touchedIds(tx, userId, old, client);
      // The same protection again at the delete: a category set since the read keeps the row.
      await tx.transaction.deleteMany({
        where: {
          userId,
          id: { in: old.filter((r) => !touched.has(r.id)).map((r) => r.id) },
          // Still a kept row: a sync that overlapped this one may have taken it over meanwhile.
          plaidTransactionId: { startsWith: LEGACY_PENDING_PREFIX },
          incomePlacement: null,
          OR: [{ categorySource: null }, { categorySource: { not: "user" } }],
        },
      });
    }
    return deleteRemoved(tx.transaction, userId, sync.removedTransactionIds);
  };
  const { replacedIds, changed, added, done } = await writeOnce(
    userId,
    async (tx) => {
      await lockLiveItem(tx, itemId);
      const replaced =
        pendingOf.size === 0
          ? []
          : await tx.transaction.findMany({
              where: { userId, plaidTransactionId: { in: [...pendingOf.keys()] }, pending: true },
              select: {
                plaidTransactionId: true,
                pfcPrimary: true,
                pfcDetailed: true,
                categorySource: true,
              },
            });
      for (const p of replaced.filter((p) => p.categorySource === "user")) {
        const row = rows.find((r) => r.plaidTransactionId === pendingOf.get(p.plaidTransactionId!));
        if (row)
          Object.assign(row, {
            pfcPrimary: p.pfcPrimary,
            pfcDetailed: p.pfcDetailed,
            categorySource: "user",
          });
      }
      const saved = await tx.transaction.findMany({
        where: { userId, plaidTransactionId: { in: rows.map((r) => r.plaidTransactionId) } },
        select: { plaidTransactionId: true, categorySource: true },
      });
      const existing = new Set(saved.map((t) => t.plaidTransactionId));
      // Categories the person set by hand survive Plaid's later changes to the transaction.
      const corrected = new Set(
        saved.filter((t) => t.categorySource === "user").map((t) => t.plaidTransactionId),
      );
      const fresh = rows.filter((r) => !existing.has(r.plaidTransactionId));
      // A pending charge kept from the link this one replaced (legacy-pending.ts) is the same charge
      // when it arrives here: the kept row takes the new id and what the person set on it stays.
      const ghosts =
        fresh.length === 0
          ? []
          : await tx.transaction.findMany({
              where: {
                userId,
                pending: true,
                plaidTransactionId: { startsWith: LEGACY_PENDING_PREFIX },
                accountId: { in: [...accountIds.values()] },
              },
              select: {
                id: true,
                accountId: true,
                date: true,
                amountCents: true,
                description: true,
                categorySource: true,
              },
            });
      const adopted =
        ghosts.length === 0
          ? new Map<string, string>()
          : adoptLegacyPending(
              ghosts,
              // A posted charge whose pending one was found by its id is that one's, not a kept row's.
              fresh
                .filter((r) => {
                  const p = pendingRef.get(r.plaidTransactionId);
                  return !p || !replaced.some((x) => x.plaidTransactionId === p);
                })
                .map((r) => ({
                  ...r,
                  pendingExternalId: pendingRef.get(r.plaidTransactionId) ?? null,
                })),
            );
      // Taken over atomically: the update only matches a row that is still a kept one, so of two syncs
      // that overlap only one gets it; the other saves its charge as a new row.
      const lost = new Set<string>();
      for (const r of fresh) {
        const ghostId = adopted.get(r.plaidTransactionId);
        if (!ghostId) continue;
        const kept = ghosts.find((g) => g.id === ghostId)?.categorySource === "user";
        const { pfcPrimary, pfcDetailed, categorySource, ...rest } = r;
        const { count: took } = await tx.transaction.updateMany({
          where: {
            id: ghostId,
            userId,
            plaidTransactionId: { startsWith: LEGACY_PENDING_PREFIX },
          },
          data: kept ? rest : { ...rest, pfcPrimary, pfcDetailed, categorySource },
        });
        if (took !== 1) lost.add(r.plaidTransactionId);
      }
      const { count } = await tx.transaction.createMany({
        data: fresh
          .filter((r) => !adopted.has(r.plaidTransactionId) || lost.has(r.plaidTransactionId))
          .map((r) => ({ ...r, userId, source: "plaid" as const })),
        skipDuplicates: true,
      });
      const replacedIds = replaced.map((p) => p.plaidTransactionId!);
      const changed: Changed[] = rows
        .filter((r) => existing.has(r.plaidTransactionId))
        .map((r) => ({ row: r, keepCategory: corrected.has(r.plaidTransactionId) }));
      // The usual sync is this one transaction, taken with one lock. A long list of changed rows (a read
      // from the start brings every row) goes a chunk at a time, each chunk in its own guarded one.
      if (changed.length <= WRITE_CHUNK) {
        await writeChanged(tx, changed);
        return {
          replacedIds,
          added: count + adopted.size - lost.size,
          changed,
          done: { removed: await finish(tx, replacedIds) },
        };
      }
      return { replacedIds, added: count + adopted.size - lost.size, changed, done: null };
    },
    client,
  );
  if (done) return { added, updated: changed.length, removed: done.removed };
  for (let i = 0; i < changed.length; i += WRITE_CHUNK) {
    await writeOnce(
      userId,
      async (tx) => {
        await lockLiveItem(tx, itemId);
        await writeChanged(tx, changed.slice(i, i + WRITE_CHUNK));
      },
      client,
    );
  }
  const removed = await writeOnce(
    userId,
    async (tx) => {
      await lockLiveItem(tx, itemId);
      return finish(tx, replacedIds);
    },
    client,
  );
  return { added, updated: changed.length, removed };
}

function streamRow(stream: TransactionStream, accountId: string) {
  return {
    accountId,
    // Plaid sends "" when it has no merchant name, so empty falls through to the description.
    merchantName: stream.merchant_name || stream.description || null,
    frequency: stream.frequency,
    lastAmountCents: toCents(stream.last_amount.amount) ?? 0,
    averageAmountCents: toCents(stream.average_amount.amount) ?? 0,
    lastDate: stream.last_date ? new Date(`${stream.last_date}T00:00:00Z`) : null,
    predictedNextDate: stream.predicted_next_date
      ? new Date(`${stream.predicted_next_date}T00:00:00Z`)
      : null,
    status: stream.status,
    isActive: stream.is_active,
    pfcPrimary: stream.personal_finance_category?.primary ?? null,
    pfcDetailed: stream.personal_finance_category?.detailed ?? null,
    transactionIds: stream.transaction_ids,
  };
}

// Plaid's recurring streams for the item. The endpoint is an add-on; when it isn't
// enabled, detection finds recurring charges itself, so this only warns.
async function saveRecurringStreams(
  db: ScopedDb,
  api: PlaidApi,
  accessToken: string,
  accountIds: Map<string, string>,
): Promise<SyncResult["recurring"]> {
  let streams: TransactionStream[];
  try {
    const data = await plaidCall(api.transactionsRecurringGet({ access_token: accessToken }));
    streams = [...data.outflow_streams, ...data.inflow_streams];
  } catch (error) {
    const code = optionalFailure(error);
    log.warn("Plaid recurring transactions unavailable; using our own detection", { code });
    return "unavailable";
  }

  const kept: string[] = [];
  await Promise.all(
    streams.map(async (stream) => {
      const accountId = accountIds.get(stream.account_id);
      if (!accountId) return;
      const row = streamRow(stream, accountId);
      await db.recurringStreams.upsert({
        where: { plaidStreamId: stream.stream_id },
        create: { ...row, userId: db.userId, plaidStreamId: stream.stream_id },
        update: row,
      });
      kept.push(stream.stream_id);
    }),
  );
  await db.recurringStreams.deleteMany({
    where: { accountId: { in: [...accountIds.values()] }, plaidStreamId: { notIn: kept } },
  });
  return "updated";
}

const day = (value: string | null) => (value ? new Date(`${value}T00:00:00Z`) : null);

// Rates, payments and due dates for the item's cards and loans (spec step 65). Like
// recurring streams, a Plaid error here (the bank doesn't support it, the person has no
// such accounts) only warns: the rest of the sync stands.
async function saveLiabilities(
  db: ScopedDb,
  api: PlaidApi,
  accessToken: string,
  itemId: string,
  client: PrismaClient,
): Promise<SyncResult["liabilities"]> {
  let data;
  try {
    data = await plaidCall(api.liabilitiesGet({ access_token: accessToken }));
  } catch (error) {
    const code = optionalFailure(error);
    log.warn("Plaid liabilities unavailable", { code });
    return "unavailable";
  }
  // Fresh balances, and the loan accounts themselves if the transactions sync had none.
  const accountIds = await saveAccounts(
    db,
    itemId,
    {
      accounts: data.accounts
        .map(normalizeAccount)
        .filter((a): a is NormalizedAccount => a !== null),
    },
    client,
  );
  // A card or loan's figures have no currency of their own: they're in its account's.
  const inDollarAccounts = new Set(
    data.accounts.filter((a) => inDollars(a.balances)).map((a) => a.account_id),
  );
  const kept: string[] = [];
  await Promise.all(
    [...new Map(normalizeLiabilities(data.liabilities).map((l) => [l.accountRef, l])).values()].map(
      async (l) => {
        const accountId = accountIds.get(l.accountRef);
        if (!accountId || !inDollarAccounts.has(l.accountRef)) return;
        const row = {
          kind: l.kind,
          aprBps: l.aprBps,
          rateType: l.rateType,
          minimumPaymentCents: l.minimumPaymentCents,
          nextPaymentDueDate: day(l.nextPaymentDueDate),
          lastPaymentCents: l.lastPaymentCents,
          lastPaymentDate: day(l.lastPaymentDate),
          originationPrincipalCents: l.originationPrincipalCents,
          originationDate: day(l.originationDate),
          payoffDate: day(l.payoffDate),
          isOverdue: l.isOverdue,
          pastDueCents: l.pastDueCents,
          ytdInterestPaidCents: l.ytdInterestPaidCents,
          description: l.description,
          hasPmi: l.hasPmi,
          escrowBalanceCents: l.escrowBalanceCents,
          hasPrepaymentPenalty: l.hasPrepaymentPenalty,
          lastStatementIssueDate: day(l.lastStatementIssueDate),
          lastStatementBalanceCents: l.lastStatementBalanceCents,
          repaymentPlan: l.repaymentPlan,
          loanStatus: l.loanStatus,
          loanStatusEndDate: day(l.loanStatusEndDate),
          outstandingInterestCents: l.outstandingInterestCents,
          principalBalanceCents: l.principalBalanceCents,
          payoffAmountCents: l.payoffAmountCents,
          loanTermMonths: l.loanTermMonths,
          paymentCount: l.paymentCount,
        };
        await db.liabilities.upsert({
          where: { accountId },
          create: { ...row, userId: db.userId, accountId },
          update: row,
        });
        kept.push(accountId);
      },
    ),
  );
  // A card or loan the bank no longer reports keeps its account, but not stale details.
  await db.liabilities.deleteMany({
    where: { account: { itemId }, accountId: { notIn: kept } },
  });
  return "updated";
}

// The person's switches in progress, for the demo bank to answer (spec step 77).
async function demoSwitches(db: ScopedDb): Promise<DemoSwitch[]> {
  const actions = await db.actions.findMany({
    where: { agentState: "switching", startedAt: { not: null } },
    select: {
      id: true,
      startedAt: true,
      decision: { select: { options: true, finding: { select: { evidence: true } } } },
    },
  });
  return actions.flatMap((a) => {
    const sw = switchOf(a.decision.options);
    const options = (a.decision.options ?? {}) as { switchTo?: unknown };
    if (!sw || typeof options.switchTo !== "string") return [];
    const merchant = (a.decision.finding.evidence as { merchant?: unknown } | null)?.merchant;
    return [
      {
        actionId: a.id,
        kind: sw.kind,
        provider: sw.provider,
        company: typeof merchant === "string" ? merchant : null,
        category: DEMO_OPTIONS.find((o) => o.id === options.switchTo)?.category ?? null,
        monthlyCents: sw.monthlyCents,
        amountCents: sw.amountCents,
        startDay: a.startedAt!.toISOString().slice(0, 10),
      },
    ];
  });
}

// The kinds of account a link holds (depository, credit, loan, investment), from /accounts/get:
// free, cached, and every account on the link. Transactions sync lists only accounts with
// transactions in it and leaves investment accounts out, so a student loan or a 401(k) would be
// missed. If Plaid can't say now, the accounts already saved for the link.
async function accountKinds(
  db: ScopedDb,
  api: PlaidApi,
  accessToken: string,
  itemId: string,
): Promise<Set<string>> {
  try {
    const { accounts } = await plaidCall(api.accountsGet({ access_token: accessToken }));
    return new Set(accounts.map((a) => String(a.type)));
  } catch (error) {
    log.warn("Couldn't list a link's accounts", { code: plaidErrorCode(error) });
    const saved = await db.accounts.findMany({ where: { itemId }, select: { type: true } });
    return new Set(saved.map((a) => a.type));
  }
}

// Investment and retirement accounts (spec step 66) and what they hold (spec step 128):
// the balances for net worth, then the securities and holdings, replaced each time, and
// the investment transactions since the last sync. An error only warns, like liabilities;
// a failure reading the transactions keeps the holdings.
async function saveInvestments(
  db: ScopedDb,
  api: PlaidApi,
  accessToken: string,
  itemId: string,
  now: Date,
  client: PrismaClient,
): Promise<SyncResult["investments"]> {
  let holdings: Awaited<ReturnType<PlaidApi["investmentsHoldingsGet"]>>["data"];
  try {
    holdings = await plaidCall(api.investmentsHoldingsGet({ access_token: accessToken }));
  } catch (error) {
    const code = optionalFailure(error);
    log.warn("Plaid investments unavailable", { code });
    return "unavailable";
  }
  const accounts = holdings.accounts
    .map((a) => normalizeAccount(a))
    .filter((a): a is NormalizedAccount => a !== null);
  const accountIds = await saveAccounts(db, itemId, { accounts }, client);
  const securityIds = await saveSecurities(db, holdings.securities.map(normalizeSecurity));
  await saveHoldings(db, accountIds, securityIds, holdings.holdings);
  await saveInvestmentTransactions(db, api, accessToken, accountIds, securityIds, now);
  return "updated";
}

async function saveSecurities(db: ScopedDb, securities: NormalizedSecurity[]) {
  // One row per security even if the bank lists it twice (the last wins, as one after another).
  securities = [...new Map(securities.map((s) => [s.ref, s])).values()];
  const saved = await Promise.all(
    securities.map((s) => {
      const data = {
        name: s.name,
        ticker: s.ticker,
        type: s.type,
        subtype: s.subtype,
        isCashEquivalent: s.isCashEquivalent,
        closePriceCents: s.closePriceCents,
        closePriceAsOf: s.closePriceAsOf ? new Date(`${s.closePriceAsOf}T00:00:00Z`) : null,
        sector: s.sector,
      };
      return db.securities.upsert({
        where: { userId_plaidSecurityId: { userId: db.userId, plaidSecurityId: s.ref } },
        create: { userId: db.userId, plaidSecurityId: s.ref, ...data },
        update: data,
        select: { id: true },
      });
    }),
  );
  return new Map(securities.map((s, i) => [s.ref, saved[i].id]));
}

async function saveHoldings(
  db: ScopedDb,
  accountIds: Map<string, string>,
  securityIds: Map<string, string>,
  holdings: Holding[],
) {
  const kept = new Map<string, string[]>([...accountIds.values()].map((id) => [id, []]));
  await Promise.all(
    [
      ...new Map(
        holdings
          .map(normalizeHolding)
          .flatMap((h) => (h ? [[`${h.accountRef}|${h.securityRef}`, h] as const] : [])),
      ).values(),
    ].map(async (h) => {
      const accountId = accountIds.get(h.accountRef);
      const securityId = securityIds.get(h.securityRef);
      if (!accountId || !securityId) return;
      const data = {
        quantity: h.quantity,
        priceCents: h.priceCents,
        priceAsOf: h.priceAsOf ? new Date(`${h.priceAsOf}T00:00:00Z`) : null,
        valueCents: h.valueCents,
        costBasisCents: h.costBasisCents,
      };
      await db.holdings.upsert({
        where: { accountId_securityId: { accountId, securityId } },
        create: { userId: db.userId, accountId, securityId, ...data },
        update: data,
      });
      kept.get(accountId)?.push(securityId);
    }),
  );
  // Whatever an account no longer holds.
  await Promise.all(
    [...kept].map(([accountId, securities]) =>
      db.holdings.deleteMany({ where: { accountId, securityId: { notIn: securities } } }),
    ),
  );
}

async function saveInvestmentTransactions(
  db: ScopedDb,
  api: PlaidApi,
  accessToken: string,
  accountIds: Map<string, string>,
  securityIds: Map<string, string>,
  now: Date,
) {
  if (accountIds.size === 0) return;
  const seen = await db.investmentTransactions.count({
    where: { accountId: { in: [...accountIds.values()] } },
  });
  const end = now.toISOString().slice(0, 10);
  const start = new Date(
    now.getTime() - (seen > 0 ? INVESTMENT_RESYNC_DAYS : INVESTMENT_HISTORY_DAYS) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  const rows: InvestmentTransaction[] = [];
  try {
    for (let offset = 0; ;) {
      const page = await plaidCall(
        api.investmentsTransactionsGet({
          access_token: accessToken,
          start_date: start,
          end_date: end,
          options: { count: INVESTMENT_TRANSACTIONS_PAGE, offset },
        }),
      );
      rows.push(...page.investment_transactions);
      offset += page.investment_transactions.length;
      if (page.investment_transactions.length === 0 || offset >= page.total_investment_transactions)
        break;
    }
  } catch (error) {
    const code = optionalFailure(error);
    log.warn("Plaid investment transactions unavailable", { code });
    return;
  }
  const data = rows.flatMap((row) => {
    const t = normalizeInvestmentTransaction(row);
    const accountId = t && accountIds.get(t.accountRef);
    if (!t || !accountId) return [];
    return [
      {
        plaidInvestmentTransactionId: t.ref,
        accountId,
        securityId: t.securityRef ? (securityIds.get(t.securityRef) ?? null) : null,
        date: new Date(`${t.date}T00:00:00Z`),
        name: t.name,
        quantity: t.quantity,
        amountCents: t.amountCents,
        priceCents: t.priceCents,
        feesCents: t.feesCents,
        type: t.type,
        subtype: t.subtype,
      },
    ];
  });
  // New ones in one go (two years of them on the first sync); ones already saved are
  // updated, since Plaid can correct them.
  const saved = new Set(
    (
      await db.investmentTransactions.findMany({
        where: {
          plaidInvestmentTransactionId: { in: data.map((d) => d.plaidInvestmentTransactionId) },
        },
        select: { plaidInvestmentTransactionId: true },
      })
    ).map((t) => t.plaidInvestmentTransactionId),
  );
  await db.investmentTransactions.createMany({
    data: data
      .filter((d) => !saved.has(d.plaidInvestmentTransactionId))
      .map((d) => ({ userId: db.userId, ...d })),
    skipDuplicates: true,
  });
  await Promise.all(
    data.flatMap(({ plaidInvestmentTransactionId, ...rest }) =>
      saved.has(plaidInvestmentTransactionId)
        ? [
            db.investmentTransactions.updateMany({
              where: { plaidInvestmentTransactionId },
              data: rest,
            }),
          ]
        : [],
    ),
  );
}

// Simulated orders the person placed through the stand-in brokerage (spec step 133), for
// the demo bank to replay into its holdings.
async function demoOrders(db: ScopedDb): Promise<DemoOrder[]> {
  const orders = await db.brokerageOrders.findMany({
    where: { partner: SIMULATED_PARTNER, status: "filled" },
    select: {
      id: true,
      ticker: true,
      side: true,
      quantity: true,
      amountCents: true,
      filledAt: true,
      account: { select: { plaidAccountId: true } },
    },
    orderBy: [{ filledAt: "asc" }, { id: "asc" }],
  });
  return orders.flatMap((o) =>
    o.account.plaidAccountId &&
    o.filledAt &&
    (o.side === "buy" || o.side === "sell" || o.side === "deposit")
      ? [
          {
            id: o.id,
            accountRef: o.account.plaidAccountId,
            ticker: o.ticker,
            side: o.side,
            quantity: o.quantity,
            amountCents: o.amountCents,
            day: o.filledAt.toISOString().slice(0, 10),
          },
        ]
      : [],
  );
}

// Just the investment side of a demo item, right after the person placed simulated orders
// (spec step 133), so the holdings show them without a whole sync.
export async function syncDemoInvestments(
  itemId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const item = await systemDb(
    "A sync job starts from the item's id, before it knows whose",
    client,
  ).plaidItem.findUnique({
    where: { id: itemId },
    select: { id: true, userId: true, accessTokenEncrypted: true, demoExtras: true },
  });
  if (!item) return;
  const accessToken = decrypt(item.accessTokenEncrypted);
  if (!isDemoToken(accessToken)) return;
  const db = scopedFor(item.userId, client);
  const api = demoPlaidApi(
    accessToken,
    now,
    [],
    await demoOrders(db),
    [],
    demoExtrasOf(item.demoExtras),
  );
  await saveInvestments(db, api, accessToken, item.id, now, client);
}

// A sync and everything it sets off read the same person's facts again and again (the detectors,
// Jane's brief, the practice replay, the numbers for Claude): with a read cache for the sync,
// each is read once until something changes (src/lib/read-cache.ts).
export async function syncItem(itemId: string, options: Options = {}): Promise<SyncResult> {
  return withReadCache(options.client ?? defaultClient, (client) =>
    syncItemWork(itemId, { ...options, client }),
  );
}

async function syncItemWork(
  itemId: string,
  {
    client = defaultClient,
    api: given,
    now = new Date(),
    progressive = false,
    onReady,
  }: Options = {},
): Promise<SyncResult> {
  // The first scan's phases, logged once as trial_timing (where the first minute goes).
  const timing = phaseTimer("first_sync");
  const wallStart = Date.now();
  // The one unscoped read: finds the item's owner so everything after is scoped to them.
  const item = await systemDb(
    "A sync job starts from the item's id, before it knows whose",
    client,
  ).plaidItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      userId: true,
      plaidItemId: true,
      accessTokenEncrypted: true,
      transactionsCursor: true,
      status: true,
      createdAt: true,
      liabilities: true,
      investments: true,
      demoExtras: true,
    },
  });
  if (!item) throw new Error("Plaid item not found");
  if ((HIDDEN_ITEM_STATUSES as readonly string[]).includes(item.status))
    throw new Error("Plaid item was replaced");
  const db = scopedFor(item.userId, client);
  const accessToken = decrypt(item.accessTokenEncrypted);
  // Books QA: a sample person's second bank login only brings its accounts and transactions;
  // the demo bank's own sync does everything else.
  const secondLogin = isSecondLoginToken(accessToken);
  // The emergency stop (docs/incident.md): a real bank isn't read. The demo bank reaches no one.
  await freshSwitches();
  if (killed("banks") && !isDemoToken(accessToken)) throw new Error("Bank syncing is paused");
  timing.mark("item");
  // The demo bank (spec step 75) answers in Plaid's place; everything after is the same.
  // Everything the demo bank needs before it can answer, together (each is a round trip):
  // what it reads about the person, its example options and sample insurance policy.
  const [demo] = await Promise.all([
    isDemoToken(accessToken)
      ? Promise.all([
          demoSwitches(db),
          demoOrders(db),
          // Spec step 112: loans a refinance paid off.
          demoPayoffs(item.userId, { client }),
          // Its example options to compare against (spec step 76), and its sample insurance
          // policy (spec step 102).
          ensureDemoOptions({ client, now }),
          ensureDemoPolicies(item.userId, { client, now }),
        ])
      : null,
  ]);
  // The demo bank (spec step 75) answers in Plaid's place; everything after is the same.
  // Spec step 159: extra stand-in accounts the person linked. Plaid's SDK loads only for a real bank.
  const api = demo
    ? demoPlaidApi(accessToken, now, demo[0], demo[1], demo[2], demoExtrasOf(item.demoExtras))
    : (given ?? (await plaid()));
  timing.mark("demo_setup");
  // A link that holds less than it asked for and has had time to settle is read again from an empty
  // cursor, once (src/lib/plaid/history.ts). The saves are upserts, so nothing doubles and a category
  // the person set stays. Never for the demo bank.
  // The history notes can't be read: no rescan and no new note (a note written without the old one would
  // forget that the rescan was done).
  const notes = isDemoToken(accessToken)
    ? null
    : await latestNotes([item.id], { client }).catch((error: unknown) => {
        log.error("Reading a bank's history notes failed", { error: String(error) });
        return null;
      });
  const realBank = notes !== null;
  const previousNote = notes?.get(item.id) ?? null;
  const rescan =
    realBank &&
    item.transactionsCursor !== null &&
    (await heldHistory(db, item.id).then(
      (held) =>
        rescanDue({
          held,
          status: previousNote?.status ?? null,
          linkedAt: item.createdAt,
          rescannedAt: previousNote?.rescannedAt ?? null,
          now,
        }),
      () => false,
    ));
  let sync: PlaidSync;
  // Whether the read from the start was done, or refused for good, and so is not to be tried again.
  let rescanSpent = rescan;
  let readFromStart: Date | null = null;
  try {
    sync = await (async () => {
      if (!rescan) return new PlaidDataSource(api, accessToken, item.transactionsCursor).load();
      // The read from the start goes once. If Plaid refuses it for good (an Item with a very large
      // history answers TRANSACTIONS_SYNC_ITEM_LIMIT_EXCEEDED to a call with no cursor,
      // plaid.com/docs/errors/transactions/), the link goes on from its saved cursor as before and the
      // attempt counts, so it is never asked again. Any other failure (a time-out, an outage) goes on
      // from the saved cursor for this run too, but does not count: a later sync tries again.
      try {
        const startedAt = new Date();
        const fromStart = await new PlaidDataSource(api, accessToken, null).load();
        readFromStart = startedAt;
        return fromStart;
      } catch (error) {
        const code = plaidErrorCode(error);
        log.warn("Reading a bank again from the start failed; going on from its saved cursor", {
          code,
        });
        rescanSpent = code === "TRANSACTIONS_SYNC_ITEM_LIMIT_EXCEEDED";
        return new PlaidDataSource(api, accessToken, item.transactionsCursor).load();
      }
    })();
  } catch (error) {
    // The cursor stays where it was, so the next sync (a webhook, the daily job) resumes from it.
    await noteSyncFailure(db, item.id, error, now, client);
    throw error;
  }
  timing.mark("load");
  // The link may have been replaced by a fuller one (src/lib/plaid/replace.ts) while Plaid answered:
  // its accounts have new Plaid ids now, and saving under the old ones would make them twice.
  if (
    (await db.plaidItems.count({
      where: { id: item.id, status: { in: [...HIDDEN_ITEM_STATUSES] } },
    })) > 0
  ) {
    throw new Error("Plaid item was replaced");
  }
  // A save that fails says why too: the cursor stays and tomorrow fails the same way, in silence.
  const [accountIds, counts] = await (async () => {
    const ids = await saveAccounts(db, item.id, sync, client);
    timing.mark("save_accounts");
    // The demo bank's home and car, once its loans are saved (spec step 67), while the
    // transactions are saved: neither waits on the other.
    const [saved] = await Promise.all([
      saveTransactions(db, ids, sync, item.id, client),
      isDemoToken(accessToken) && !secondLogin
        ? ensureDemoAssets(item.userId, item.id, { client, now })
        : null,
    ]);
    return [ids, saved] as const;
  })().catch(async (error) => {
    await noteSyncFailure(db, item.id, error, now, client);
    throw error;
  });
  // A finished read from the start: what Plaid no longer lists goes (src/lib/plaid/reread-finish.ts).
  let reread: RereadResult | null = null;
  if (readFromStart) {
    reread = await finishRead(item.userId, accountIds, sync, client, readFromStart, item.id);
    counts.removed += reread.removed;
    if (reread.spent === false) rescanSpent = false;
  }
  // From here the chat can open (accounts and transactions are in).
  timing.mark("save_transactions");
  // Not on an empty first batch: Plaid has nothing ready yet, and the chat would open on no data.
  if (progressive && item.transactionsCursor === null && !sync.notReady) {
    timing.log("chat_ready");
    onReady?.();
  }
  // Plaid bills Liabilities and Investments from Jane's first read of each (they're consented in
  // Link, ./link.ts), so a real bank's are read only when the link has that kind of account: a
  // checking-only link pays for neither. The demo bank's always.
  const demoBank = isDemoToken(accessToken);
  const investmentsOn = item.investments && (demoBank || plaidInvestmentsEnabled());
  const kinds =
    demoBank || !(item.liabilities || investmentsOn)
      ? null
      : await accountKinds(db, api, accessToken, item.id);
  const holds = (type: string) => kinds?.has(type) === true;
  const readsLiabilities = item.liabilities && (demoBank || holds("credit") || holds("loan"));
  const readsInvestments = investmentsOn && (demoBank || holds("investment"));
  // Independent of each other (their own tables), so together: the investments alone were
  // five seconds on live for a person with holdings, with the brief waiting behind them.
  const [recurring, liabilities, investments] = await Promise.all([
    saveRecurringStreams(db, api, accessToken, accountIds),
    readsLiabilities ? saveLiabilities(db, api, accessToken, item.id, client) : ("off" as const),
    readsInvestments
      ? saveInvestments(db, api, accessToken, item.id, now, client)
      : ("off" as const),
  ]);
  timing.mark("recurring_liabilities_investments");
  // A sample person's values list and named beneficiaries (steps 236 and 237), once their
  // accounts are in and before the detectors run. Never fails the sync.
  if (isDemoToken(accessToken) && !secondLogin && item.transactionsCursor === null) {
    await ensureDemoInvestingFacts(item.userId, item.id, { client, now }).catch((error) =>
      log.error("Seeding the sample person's investing facts failed", {
        error: String(error),
      }),
    );
    // The home hub's net worth line: a year of month-end balances, worked back from today's
    // through their transactions (a real bank's history; real accounts build theirs daily).
    await ensureDemoBalanceHistory(item.userId, item.id, { client, now }).catch((error) =>
      log.error("Seeding the sample person's balance history failed", {
        error: String(error),
      }),
    );
    // Books QA: the Reyes' joint savings comes in again through the other parent's login,
    // before detection and the books check look at their accounts.
    const second = await ensureDemoSecondLogin(item.userId, { client });
    if (second) {
      await syncItem(second, { client, now }).catch((error) =>
        log.error("Syncing the sample person's second login failed", {
          error: String(error),
        }),
      );
    }
  }

  const nextCursor = (reread?.keepCursor ? item.transactionsCursor : sync.nextCursor) || null;
  const { count: stillThere } = await db.plaidItems.updateMany({
    // Never over a link that was replaced while this sync waited on Plaid.
    where: { id: item.id, status: { notIn: [...HIDDEN_ITEM_STATUSES] } },
    data: {
      // Plaid's empty cursor means it has nothing yet, which isn't a first sync done.
      transactionsCursor: nextCursor,
      lastSyncedAt: now,
      status: ITEM_STATUS.active,
      lastErrorCode: null,
      lastErrorAt: null,
    },
  });
  if (stillThere === 0) {
    // A fuller link took this one's accounts while this sync saved under their old Plaid ids: what it
    // made is a second copy, and a replaced link has no accounts of its own (src/lib/plaid/replace.ts),
    // so they go, with their rows.
    await db.accounts.deleteMany({ where: { itemId: item.id } });
    throw new Error("Plaid item was replaced");
  }

  // How far back this link's history goes, written down for the person and the team. Never fails the sync.
  if (realBank) {
    await recordHistory(
      db,
      item,
      {
        status: sync.updateStatus,
        cursorMoved: nextCursor !== item.transactionsCursor,
        rescanned: rescanSpent,
        rereadHeld: reread?.held ?? null,
        previous: previousNote,
        now,
      },
      { client },
    ).catch((error) => log.error("Noting a bank's history failed", { error: String(error) }));
  }

  // The chart's past, worked back from the transactions just saved (a later, older batch moves it
  // too). Never fails the sync; the demo bank writes its own year at its first scan.
  // Every sync, so a failed one is made good by the next, even one that brings nothing new.
  if (!isDemoToken(accessToken)) {
    await rebuildPastBalances(item.userId, { client, now }).catch((error) =>
      log.error("Working back past balances failed", { error: String(error) }),
    );
  }

  const result: SyncResult = {
    accounts: accountIds.size,
    ...counts,
    firstSync: !item.transactionsCursor,
    ...(sync.historyPending ? { historyPending: true } : {}),
    recurring,
    liabilities,
    investments,
  };
  // Counts only, never rows or tokens.
  log.info("Plaid sync done", {
    itemId: item.id,
    added: counts.added,
    updated: counts.updated,
    removed: counts.removed,
    historyPending: sync.historyPending,
  });
  if (secondLogin) return result;
  // A first report from no rows would say nothing's wrong: the next sync does the first scan's work.
  if (sync.notReady && result.firstSync) return { ...result, notReady: true };
  if (result.firstSync) {
    // An event that fails to write must not skip the first brief: the cursor is saved, so no later
    // sync is a first one.
    try {
      await track(item.userId, "first_sync_completed", {
        accounts: result.accounts,
        transactions: result.added,
        recurring,
        liabilities,
        investments,
      });
    } catch (error) {
      log.error("Couldn't record a first sync", { error: String(error) });
    }
  }

  timing.mark("cursor_and_track");
  // Regular cash deposits count as income before Jane reads the month (src/categorize/cash-income.ts).
  await markCashIncome(db);
  // New rows can show a move between their own accounts (see src/categorize/reapply.ts).
  await reapplyRules(item.userId, { client });
  const detection = await runDetection(item.userId, { client, now });
  // When the findings existed, on the sync's own clock: its "now" may be set (a test, a replay).
  const foundAt = new Date(now.getTime() + (Date.now() - wallStart));
  // Jane's 24/7 engine: what this change found that's new, and the best of it told now, not at
  // tomorrow's brief (src/lib/live/arrivals.ts). Never fails the sync.
  await recordArrivalsSafely(item.userId, detection.createdKeys, {
    client,
    now,
    ...(await whatSetOffSync(item.plaidItemId, { client, startedAt: now }).catch(() => ({
      trigger: "sync" as const,
      triggerAt: now,
    }))),
    foundAt,
    firstScan: result.firstSync,
  });
  // What a market change could help this person with, for reverse matching (src/lib/live/watches.ts).
  await refreshWatchesSafely(item.userId, { client });
  // Phase AW: a sample person's practice portfolio starts by itself, weeks back, before the
  // first suggestions, so "start a practice portfolio" never is one; its days are replayed
  // beside the sector work below. Never fails the sync. Loaded here, not at the top: the practice
  // run reaches this file again.
  const practice =
    isDemoToken(accessToken) && result.firstSync && !secondLogin
      ? await import("@/lib/practice/demo-start")
          .then(async (m) => {
            const plan = await m.startDemoPractice(item.userId, { client, now });
            return plan ? { m, plan } : null;
          })
          .catch((error) => {
            log.error("Starting the sample person's practice portfolio failed", {
              error: String(error),
            });
            return null;
          })
      : null;
  // Someone watching their first scan is looking at the chat: Jane's first words come at once,
  // whatever the hour (quiet hours had left a person scanned at night with no brief at all).
  const scanTrigger = progressive && result.firstSync ? "open" : "sync";
  timing.mark("detection");
  // The first scan after linking: what people see first (the findings) is posted right after
  // detection, before the slower sector work below; the chat is already open and fills in.
  if (progressive && result.firstSync) {
    // Jane's first words lead with what the detectors found for this person (spec step 265), so
    // those are worked out first, right after detection and before the slow sector work. Never
    // the old, generic brief for someone whose first scan is running. A problem here falls
    // back to the findings alone.
    // Insurers in the payments join the profile first, as a later sync does, so the first cards
    // read them and the scan never ends short of what its rows show (debug 2, sweep 12).
    await policiesFromPayments(item.userId, { client, now }).catch((error) =>
      log.error("Finding policies from payments in the first scan failed", {
        error: String(error),
      }),
    );
    await scanSuggestions(item.userId, { client, now }).catch((error) =>
      log.error("The first scan's suggestions failed", { error: String(error) }),
    );
    timing.mark("suggestions");
    await runJaneAgentSafely(item.userId, { client, now, trigger: scanTrigger, early: true });
    timing.mark("first_brief");
    timing.log("first_brief");
    // The brief is in the chat. The whole snapshot is kept now, for the chat's first question,
    // before the slow sector work; then the scan is over for the person (the page stops
    // reloading itself). Marking it done earlier let the open chat start its own run while
    // the scan was still working, and the end-to-end flows that wait for its findings failed.
    await keepFullSnapshot(item.userId, { client, now });
    await markScanDone(item.userId, { client, now }).catch((error) =>
      log.error("Marking the scan done failed", { error: String(error) }),
    );
  } else {
    // Insurers in the payments join the profile on every later sync, whether or not it changed
    // anything: Jane's run below adds them too, but says nothing in quiet hours (debug 2, 11-20 at
    // 06:01: Bills had "Progressive Insurance $154.99" while Insurance said car cover was "Not on
    // file"), and a link left short of what its rows show was never repaired by a refresh that
    // brought nothing new (debug 2, sweep 12: 2 of 4 links of one sandbox person). Idempotent.
    await policiesFromPayments(item.userId, { client, now }).catch((error) =>
      log.error("Finding policies from payments after a sync failed", { error: String(error) }),
    );
  }
  if (!(progressive && result.firstSync) && result.added + result.updated + result.removed > 0) {
    // A later sync that changed transactions rescans the suggestions, as an upload does
    // (src/lib/import/background.ts): Plaid sends a new link's older history after its first 30
    // days, and the day's cards kept "3 accounts in 1 month of data" and "could drop to -$272.26
    // … if no pay comes in" until the night's run, though the paydays had come in (debug 2, 11-16).
    // The insurers above are in by now, so the rescan reads them.
    await scanSuggestions(item.userId, { client, now }).catch((error) =>
      log.error("Rescanning the suggestions after a sync failed", { error: String(error) }),
    );
    // And the cards of findings the rescan removed go now, as after a removal: Jane's run below
    // does it too, but says nothing in quiet hours (debug 2, 11-20 at 06:01: the dock kept "could
    // drop to -$272.26 … if no pay comes in" after the paychecks came in).
    await closeSettled(item.userId, { client, now }).catch((error) =>
      log.error("Putting away settled cards after a sync failed", { error: String(error) }),
    );
  }
  // After detection these don't depend on each other, so they run together; the sample
  // person's first screen is waiting on this sync.
  // None of it may stop the rest: a failure in one sector's work (a slow database, a partner
  // that errors) used to end the sync here, so Jane's last words and the end of the scan never
  // came and a new person's chat said "still going through your accounts" for good.
  const sectors = await Promise.allSettled([
    // New charges may show that a switch went through (spec step 77).
    confirmSwitches({ client, now, userId: item.userId }),
    // Spec step 105: an insurance switch whose first payment went through.
    confirmInsuranceSwitches({ client, now, userId: item.userId }),
    // Spec step 104: Jane reshops insurance that renews soon or went up, on its own. A
    // problem there never fails the sync; the daily run tries again.
    // Spec step 106: and checks the cover once a year and after a life event.
    insuranceAfterSync(item.userId, { client, now }),
    // The sample person's practice days, replayed (src/lib/practice/demo-start.ts).
    practice ? practice.m.replayDemoPractice(item.userId, practice.plan, { client, now }) : null,
    // Card text from Claude, as a job: retried later if it fails, without failing the sync.
    (async () =>
      runJob(await enqueueJob("explain_findings", { userId: item.userId }, { client }), {
        client,
      }))(),
  ]);
  for (const result of sectors) {
    if (result.status === "rejected") {
      log.error("A sector's work after the sync failed", {
        error: scrub(String(result.reason)),
      });
    }
  }
  timing.mark("sectors");
  // Jane says what's new in the chat (spec step 82); a problem there never fails the sync.
  await runJaneAgentSafely(item.userId, { client, now, trigger: scanTrigger });
  await markScanDone(item.userId, { client, now });
  timing.mark("last_run");
  // The person's numbers for Claude, saved now so the chat reads them in one query instead of
  // looking every sector up while someone waits. Loaded here, not at the top: that file
  // reaches this one again through the jobs.
  await import("@/lib/jane-agent/claude-tools")
    .then((m) => m.refreshPrimer(item.userId, { client, now }))
    .catch((error) => log.error("Saving the numbers for Claude failed", { error: String(error) }));
  timing.mark("primer");
  // Only the first scan of a person is the one being timed.
  if (progressive && result.firstSync) {
    timing.done({ added: result.added, accounts: result.accounts });
  }
  return result;
}

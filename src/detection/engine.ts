import { log } from "@/lib/log";
import { expectedFor, loadTaught, missingRefundAlerts } from "@/lib/unusual";
import {
  COUNT_ONLY_WHEN_APPROVED,
  MONEY_FOUND_MIN_CONFIDENCE,
  REFUND_FINDING_TYPES,
  RESURFACE_DECLINED_CHANGE,
} from "@/config/detection";
import type { Finding, FindingStatus, FindingType, PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { raiseAlerts } from "@/lib/alerts";
import { recordOpsEvent } from "@/lib/ops-alerts";
import { confirmRefunds } from "@/lib/agent/refund-check";
import { refundChargesAfterCancel } from "@/lib/agent/refund-after-cancel";
import { refreshProposals } from "@/lib/proposals";
import { applyStandingRules } from "@/lib/standing-rules";
import { db as defaultClient } from "@/lib/db";
import { removeOrphans } from "@/lib/evidence/orphans";
import { llmModel } from "@/lib/anthropic";
import { scopedFor, type ScopedDb } from "@/lib/db-scoped";
import { todayOf } from "@/lib/today";
import { BUDGET_SUGGESTION_MONTHS } from "@/config/budgets";
import { budgetSummary, overBudgetAlerts } from "@/insights/budgets";
import { loadInsightTransactions } from "@/insights/load";
import { detectAlerts, dueReportedCategories } from "./alerts";
import { findingCardId } from "@/config/card-status";
import { cardsOff, holdBack } from "@/lib/card-switch";
import { checkCandidates } from "./check";
import { detect } from "./detect";
import { atLeast } from "./helpers";
import { isAmbiguousRecurring } from "./rules/subscription-review";
import { buildStreams } from "./streams";
import { SUBSCRIPTION_PROMPT_VERSION, checkSubscriptions } from "@/lib/subscription-check";
import { isTrialUser } from "@/lib/trial-ids";
import type { Candidate, DetectionInput } from "./types";
import { loadInput } from "./input";
import { isoDate } from "./units";
import type { anthropic } from "@/lib/anthropic";
import { meteredClaude } from "@/lib/claude-budget";
import { systemDb } from "@/lib/system-db";
import { loadCardInterest } from "@/lib/card-interest";

// Findings the person can still act on, and the ones where they've said yes.
const OPEN_STATUSES: FindingStatus[] = ["new", "shown", "approved", "in_progress"];
const APPROVED_STATUSES: FindingStatus[] = ["approved", "in_progress"];
// Findings nobody has decided on yet. Only these are removed when a scan stops finding them.
const UNDECIDED_STATUSES: FindingStatus[] = ["new", "shown"];

export type ExistingFinding = Pick<
  Finding,
  | "id"
  | "type"
  | "key"
  | "title"
  | "annualSavingsCents"
  | "amountCents"
  | "confidence"
  | "evidence"
  | "status"
>;

export type Plan = {
  create: Candidate[];
  update: { id: string; candidate: Candidate; resurface: boolean }[];
  remove: string[];
  unchanged: number;
  stillDeclined: number;
};

// JSON with keys sorted, so evidence read back from Postgres (jsonb reorders keys)
// compares equal to the same evidence built fresh.
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function sameContent(existing: ExistingFinding, candidate: Candidate): boolean {
  return (
    existing.title === candidate.title &&
    existing.annualSavingsCents === candidate.annualSavingsCents &&
    existing.amountCents === candidate.amountCents &&
    existing.confidence === candidate.confidence &&
    stableJson(existing.evidence) === stableJson(candidate.evidence)
  );
}

function changedEnough(before: number | null, after: number | null): boolean {
  if (before === null || after === null) return false;
  if (before === 0) return after !== 0;
  return Math.abs(after - before) / Math.abs(before) > RESURFACE_DECLINED_CHANGE;
}

// Subscription findings are keyed "merchant:<merchant key>".

const idOf = (f: { type: string; key: string }) => `${f.type}\u0000${f.key}`;

// Pure: decides what to write. New opportunities are created; known ones are updated in
// place (keeping their status) only when something changed. A declined finding is left
// exactly as the person declined it, unless its amount moved by more than
// RESURFACE_DECLINED_CHANGE, in which case it comes back as new. Undecided findings this
// scan no longer produces (a cancelled subscription, fees older than the lookback) are
// removed; anything the person has decided on is kept.
export function planChanges(existing: ExistingFinding[], candidates: Candidate[]): Plan {
  const byKey = new Map(existing.map((f) => [idOf(f), f]));
  const detected = new Set(candidates.map(idOf));
  const plan: Plan = {
    create: [],
    update: [],
    remove: existing
      .filter((f) => UNDECIDED_STATUSES.includes(f.status) && !detected.has(idOf(f)))
      .map((f) => f.id),
    unchanged: 0,
    stillDeclined: 0,
  };

  for (const candidate of candidates) {
    const found = byKey.get(idOf(candidate));
    if (!found) {
      plan.create.push(candidate);
    } else if (found.status === "declined") {
      if (changedEnough(found.amountCents, candidate.amountCents)) {
        plan.update.push({ id: found.id, candidate, resurface: true });
      } else {
        plan.stillDeclined += 1;
      }
    } else if (sameContent(found, candidate)) {
      plan.unchanged += 1;
    } else {
      plan.update.push({ id: found.id, candidate, resurface: false });
    }
  }
  return plan;
}

function contentOf(candidate: Candidate) {
  return {
    title: candidate.title,
    annualSavingsCents: candidate.annualSavingsCents,
    amountCents: candidate.amountCents,
    confidence: candidate.confidence,
    evidence: candidate.evidence,
  };
}

// One planned update. A resurfacing one was planned from a declined read, so it writes only while
// the finding is still declined: a decision made since (the person approved it mid-scan) is never
// set back to new (CodeRabbit 1c). Returns whether it wrote.
export async function writeFindingUpdate(
  db: Pick<ScopedDb, "findings">,
  { id, candidate, resurface }: Plan["update"][number],
): Promise<boolean> {
  if (!resurface) {
    await db.findings.update({ where: { id }, data: contentOf(candidate) });
    return true;
  }
  const { count } = await db.findings.updateMany({
    where: { id, status: "declined" },
    data: { ...contentOf(candidate), status: "new" },
  });
  return count > 0;
}

export type DetectionSummary = {
  counts: Record<FindingType, number>;
  created: number;
  updated: number;
  resurfaced: number;
  removed: number;
  moneyFoundCents: number;
  // What this run found that wasn't there before, for Jane's 24/7 engine (src/lib/live/arrivals.ts).
  createdKeys: { type: FindingType; key: string }[];
};

const NO_FINDINGS: Record<FindingType, number> = {
  subscription_review: 0,
  duplicate_subscription: 0,
  price_increase: 0,
  bank_fees: 0,
  idle_cash: 0,
  insurance_reshop: 0,
  card_interest: 0,
  low_balance_risk: 0,
  duplicate_charge: 0,
  charge_after_cancel: 0,
  trial_conversion: 0,
  bill_negotiation: 0,
  covered_by_card: 0,
};

type Options = {
  client?: PrismaClient;
  now?: Date;
  checkSubscriptions?: typeof checkSubscriptions;
};

// Merchant keys Claude has called subscriptions. Recurring charges whose category doesn't
// settle it are asked about once per merchant; every answer, yes or no, is kept so the
// same merchant is never asked twice.
async function subscriptionMerchantKeys(
  db: ScopedDb,
  input: DetectionInput,
  check: typeof checkSubscriptions,
  claude: typeof anthropic,
): Promise<{ yes: string[]; no: string[] }> {
  const stored = await db.subscriptionChecks.findMany({
    select: { merchantKey: true, isSubscription: true },
  });
  const known = new Map(stored.map((c) => [c.merchantKey, c.isSubscription]));

  const keyByName = new Map<string, string>();
  for (const stream of buildStreams(input).filter(isAmbiguousRecurring)) {
    if (!known.has(stream.merchantKey)) keyByName.set(stream.merchant, stream.merchantKey);
  }
  // A sample person's scan never asks Claude: anyone can make one (src/lib/trial.ts).
  if (keyByName.size > 0 && !isTrialUser(db.userId)) {
    const answers = await check([...keyByName.keys()].sort(), { claude });
    const rows = [...answers].flatMap(([name, isSubscription]) => {
      const merchantKey = keyByName.get(name);
      return merchantKey ? [{ merchantKey, isSubscription }] : [];
    });
    if (rows.length > 0) {
      await db.subscriptionChecks.createMany({
        data: rows.map((row) => ({
          userId: db.userId,
          ...row,
          model: llmModel(),
          promptVersion: SUBSCRIPTION_PROMPT_VERSION,
        })),
        skipDuplicates: true,
      });
      for (const row of rows) known.set(row.merchantKey, row.isSubscription);
    }
  }
  const keys = (answer: boolean) =>
    [...known]
      .filter(([, isSubscription]) => isSubscription === answer)
      .map(([key]) => key)
      .sort();
  return { yes: keys(true), no: keys(false) };
}

// Runs every rule on the user's data and saves the results. Safe to run as often as we
// like: a second run with the same data changes nothing.
export async function runDetection(
  userId: string,
  {
    client = defaultClient,
    now = new Date(),
    checkSubscriptions: check = checkSubscriptions,
  }: Options = {},
): Promise<DetectionSummary> {
  const db = scopedFor(userId, client);
  // First, what was built from data that is gone (a bank disconnected, an upload removed): it
  // goes, decisions and actions included, so nothing says it again (src/lib/evidence/orphans.ts).
  await removeOrphans(userId, { client });
  const input = await loadInput(db, await todayOf(userId, { client, now }), client);
  const answers = await subscriptionMerchantKeys(db, input, check, meteredClaude(db.userId));
  input.subscriptionMerchantKeys = answers.yes;
  input.declinedSubscriptionMerchantKeys = answers.no;
  const detected = detect(input);
  // A card's interest finding is worth a year of its interest from the balance and rate, the same
  // figure as the brief and the chat (the card interest page); the charges seen stay as the
  // finding's amount. Without that figure (real accounts, no lender partner) the charges seen stand.
  if (detected.some((c) => c.type === "card_interest")) {
    const view = await loadCardInterest(userId, { client, now }).catch(() => null);
    if (view?.available) {
      for (const c of detected) {
        const card = view.cards.find((x) => `account:${x.accountId}` === c.key);
        if (c.type === "card_interest" && card) {
          c.annualSavingsCents = card.interestYearCents;
          // So its line can say "at today's balance": only this figure is from the balance.
          c.evidence = { ...c.evidence, interestFrom: "balance" };
        }
      }
    }
  }

  // Gate 2 (findings gates): each card's claim is re-read from the raw transactions just before it is
  // stored; one that fails is not stored (an undecided one already stored goes, as when a scan stops
  // finding it) and the scan counts it: the type, nothing else.
  const { kept: checked, dropped } = checkCandidates(input, detected);
  for (const d of dropped) {
    await recordOpsEvent("card_check_failed", {
      code: d.candidate.type.toUpperCase(),
      userId,
      client,
      now,
    });
  }

  // Silent first, and held back by hand (gate 4): a card type registered as silent, or held back by a
  // person's row, is computed (and counted if silent) but not stored.
  const candidates = await holdBack(checked, (c) => findingCardId(c.type), await cardsOff(client), {
    client,
    now,
    userId,
  });

  const existing = await db.findings.findMany({
    select: {
      id: true,
      type: true,
      key: true,
      title: true,
      annualSavingsCents: true,
      amountCents: true,
      confidence: true,
      evidence: true,
      status: true,
    },
  });
  const plan = planChanges(existing, candidates);

  if (plan.create.length > 0) {
    await db.findings.createMany({
      data: plan.create.map((c) => ({ userId, type: c.type, key: c.key, ...contentOf(c) })),
      // Two scans racing (e.g. two imports at once) can't create the same finding twice.
      skipDuplicates: true,
    });
  }
  if (plan.remove.length > 0) {
    // The status check repeats the plan's, so a finding decided on mid-scan is never lost.
    await db.findings.deleteMany({
      where: { id: { in: plan.remove }, status: { in: UNDECIDED_STATUSES } },
    });
  }
  // Only a resurfacing that wrote counts: one the person approved mid-scan was kept as approved.
  let resurfaced = 0;
  for (const change of plan.update) {
    const wrote = await writeFindingUpdate(db, change);
    if (wrote && change.resurface) resurfaced += 1;
  }

  const firstRun = await systemDb(
    "A person's own row: jane_rls only reads users",
    client,
  ).user.updateMany({
    // Not for someone with nothing linked or uploaded (left after removing the last one): their
    // next bank or file is a first scan (src/lib/jane-agent/fresh-start.ts).
    where: { id: userId, firstDetectionAt: null, accounts: { some: {} } },
    data: { firstDetectionAt: now },
  });

  // Alerts never stop a scan: if saving or emailing them fails, the findings still stand.
  try {
    const alerts = detectAlerts(input, candidates, {
      knownFindings: new Set(existing.map(idOf)),
      firstScan: firstRun.count > 0,
      taught: await loadTaught(userId, { client }),
      expected: await expectedFor(userId, { client, now }),
      dueReported: dueReportedCategories(
        (
          await db.accounts.findMany({
            where: { type: { in: ["credit", "loan"] } },
            select: {
              type: true,
              subtype: true,
              liability: { select: { nextPaymentDueDate: true } },
            },
          })
        ).map((a) => ({
          type: a.type,
          subtype: a.subtype,
          nextDue: a.liability?.nextPaymentDueDate ? isoDate(a.liability.nextPaymentDueDate) : null,
        })),
        input.asOf,
      ),
    });
    const budgets = await db.budgets.findMany({ select: { category: true, amountCents: true } });
    const overBudget =
      budgets.length === 0
        ? []
        : overBudgetAlerts(
            budgetSummary(
              await loadInsightTransactions(db, input.asOf, BUDGET_SUGGESTION_MONTHS + 1),
              budgets,
              input.asOf,
            ),
          );
    // Spec step 208: refunds that never arrived come from the team's actions.
    const refunds = await missingRefundAlerts(userId, { client, now });
    await raiseAlerts(userId, [...alerts, ...overBudget, ...refunds], { client, now });
  } catch (error) {
    log.error("Alerts failed", { userId, error: String(error) });
  }

  // The person's standing rules approve matching findings. Like alerts, a failure here
  // never stops the scan.
  try {
    await applyStandingRules(userId, { client, now });
  } catch (error) {
    log.error("Standing rules failed", { userId, error: String(error) });
  }

  // A charge after a cancellation Jane did gets its refund asked for (spec step 53).
  try {
    await refundChargesAfterCancel(userId, { client });
  } catch (error) {
    log.error("Refund after cancel failed", { userId, error: String(error) });
  }

  // Set-up proposals follow the person's numbers (spec step 55).
  try {
    await refreshProposals(userId, { client, now });
  } catch (error) {
    log.error("Proposals failed", { userId, error: String(error) });
  }

  // Refunds coming back in the transactions close their actions (spec step 52).
  try {
    await confirmRefunds(userId, { client, now });
  } catch (error) {
    log.error("Refund check failed", { userId, error: String(error) });
  }

  const counts = { ...NO_FINDINGS };
  for (const c of candidates) counts[c.type] += 1;
  const summary: DetectionSummary = {
    counts,
    created: plan.create.length,
    updated: plan.update.filter((u) => !u.resurface).length,
    resurfaced,
    removed: plan.remove.length,
    moneyFoundCents: await moneyFound(userId, { client }),
    createdKeys: plan.create.map((c) => ({ type: c.type, key: c.key })),
  };
  await track(userId, "detection_completed", {
    ...counts,
    created: summary.created,
    updated: summary.updated,
    resurfaced: summary.resurfaced,
    removed: summary.removed,
    money_found_cents: summary.moneyFoundCents,
  });
  return summary;
}

type MoneyFoundRow = Pick<Finding, "type" | "status" | "confidence" | "annualSavingsCents">;

const counted = (f: MoneyFoundRow) =>
  f.annualSavingsCents !== null &&
  OPEN_STATUSES.includes(f.status) &&
  atLeast(f.confidence, MONEY_FOUND_MIN_CONFIDENCE) &&
  (!COUNT_ONLY_WHEN_APPROVED.includes(f.type) || APPROVED_STATUSES.includes(f.status));

// Pure part of moneyFound, so the counting rules can be tested without a database.
export function sumMoneyFound(findings: MoneyFoundRow[]): number {
  return sumMoneyFoundParts(findings).cents;
}

// Money found, and the part of it that comes back once (REFUND_FINDING_TYPES) rather than every
// year, so a page doesn't call a $210 double charge "$210 a year" (debugger 10-31).
export function sumMoneyFoundParts(findings: MoneyFoundRow[]): MoneyFoundParts {
  const open = findings.filter(counted);
  const sum = (list: MoneyFoundRow[]) => list.reduce((s, f) => s + (f.annualSavingsCents ?? 0), 0);
  return {
    cents: sum(open),
    onceCents: sum(open.filter((f) => REFUND_FINDING_TYPES.includes(f.type))),
  };
}

export type MoneyFoundParts = { cents: number; onceCents: number };

// The part that comes every year, for what says "/yr" (the share card, the upload chip): a
// double charge's $210 back is never "$210/yr" (review 10-31).
export const yearlyFoundCents = (parts: MoneyFoundParts) => parts.cents - parts.onceCents;

export async function moneyFoundYearly(
  userId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<number> {
  return yearlyFoundCents(await moneyFoundParts(userId, { client }));
}

// The headline number: savings across open findings we're confident enough in, yearly ones and
// money back once (moneyFoundParts says how much of it is which).
export async function moneyFound(
  userId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<number> {
  return (await moneyFoundParts(userId, { client })).cents;
}

export async function moneyFoundParts(
  userId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<MoneyFoundParts> {
  const findings = await scopedFor(userId, client).findings.findMany({
    where: { status: { in: OPEN_STATUSES }, annualSavingsCents: { not: null } },
    select: { type: true, status: true, confidence: true, annualSavingsCents: true },
  });
  return sumMoneyFoundParts(findings);
}

// True once detection has finished for this user at least once (see /scanning).
export async function isFirstDetectionComplete(
  userId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<boolean> {
  const user = await scopedFor(userId, client).me.findUnique({
    where: { id: userId },
    select: { firstDetectionAt: true },
  });
  return Boolean(user?.firstDetectionAt);
}

import { REFUND_ACTION_TYPES, REFUND_MATCH_MIN_SHARE } from "@/config/agent";
import { givesFeeBack } from "@/planning/bank-fees";
import { isInterestCredit, refundSubject } from "@/planning/fee-credits";
import { normalizeMerchant } from "@/data-sources/merchant";
import type { ActionStatus, PrismaClient } from "@/generated/prisma/client";
import { sendStatusEmail, statusEmail } from "@/lib/action-emails";
import { FINDING_STATUS } from "@/lib/action-status";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { refundCounted } from "@/lib/case/choices";
import { moveCase, withCase } from "@/lib/case/log";
import { scopedFor } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import { formatCents } from "@/lib/money";
import { note } from "./action";
import { isoDay as dayOf } from "@/lib/dates";

// Confirms refunds from the person's own transactions: after each scan, every open or
// finished refund action looks for the money coming back. A refund seen closes the action
// (if a reply hadn't already) and replaces the card's estimate in "saved so far" with what
// actually came back.

type Credit = {
  id: string;
  date: Date;
  amountCents: number;
  description: string;
  merchantName: string | null;
  accountId: string;
  pfcPrimary: string | null;
};

type RefundAction = {
  type: string;
  createdAt: Date;
  evidence: unknown;
};

// Pure: whether a credit is this action's refund coming back.
export function isRefundFor(action: RefundAction, credit: Credit): boolean {
  if (credit.amountCents >= 0 || dayOf(credit.date) < dayOf(action.createdAt)) return false;
  const evidence = (action.evidence ?? {}) as { merchant?: unknown; accountId?: unknown };
  if (action.type === "recover_bank_fees") {
    return (
      credit.accountId === evidence.accountId &&
      // The one reading of a fee given back (src/planning/bank-fees.ts): not an interest or finance charge,
      // a school's or gym's refund, or a payment processor's or pay app's.
      !isInterestCredit(credit.description) &&
      // A school's, gym's or shop's refund names what it refunds (no fee is known here to share it).
      refundSubject(credit.description).length === 0 &&
      givesFeeBack({
        description: credit.description,
        amountCents: credit.amountCents,
        pfc: credit.pfcPrimary === "BANK_FEES" ? "BANK_FEES_OTHER_BANK_FEES" : null,
      })
    );
  }
  const want =
    typeof evidence.merchant === "string" ? normalizeMerchant(evidence.merchant)?.key : null;
  const got = normalizeMerchant(credit.merchantName ?? credit.description)?.key;
  return Boolean(want && got && (got === want || got.startsWith(`${want} `)));
}

// What was asked for: the refund on the card, or for fees the total charged.
export function expectedCents(
  cardSnapshot: unknown,
  evidence: unknown,
  actionType?: string,
): number | null {
  const card = (cardSnapshot ?? {}) as { annualSavingsCents?: unknown };
  const total = (evidence as { totalCents?: unknown } | null)?.totalCents;
  // For fees the card's figure is a pace over a year, not what was charged: ask for the total.
  if (actionType === "recover_bank_fees" && typeof total === "number" && total > 0) return total;
  if (typeof card.annualSavingsCents === "number") return card.annualSavingsCents;
  return typeof total === "number" ? total : null;
}

export async function confirmRefunds(
  userId: string,
  {
    client = defaultClient,
    now = new Date(),
    notify = sendStatusEmail,
  }: { client?: PrismaClient; now?: Date; notify?: typeof sendStatusEmail } = {},
): Promise<number> {
  const db = scopedFor(userId, client);
  const actions = await db.actions.findMany({
    where: {
      type: { in: [...REFUND_ACTION_TYPES] },
      refundSeenAt: null,
      status: { in: ["queued", "in_progress", "waiting_on_user", "done"] },
    },
    select: {
      id: true,
      type: true,
      status: true,
      createdAt: true,
      startedAt: true,
      decision: {
        select: {
          findingId: true,
          cardSnapshot: true,
          finding: { select: { evidence: true } },
        },
      },
      user: { select: { email: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  if (actions.length === 0) return 0;
  const since = actions.reduce((min, a) => (a.createdAt < min ? a.createdAt : min), now);
  const credits = await db.transactions.findMany({
    where: { amountCents: { lt: 0 }, date: { gte: new Date(dayOf(since)) } },
    select: {
      id: true,
      date: true,
      amountCents: true,
      description: true,
      merchantName: true,
      accountId: true,
      pfcPrimary: true,
    },
    orderBy: { date: "asc" },
  });
  // A credit only ever confirms one refund.
  const used = new Set<string>();
  let confirmed = 0;
  for (const action of actions) {
    const expected = expectedCents(
      action.decision.cardSnapshot,
      action.decision.finding.evidence,
      action.type,
    );
    if (!expected || expected <= 0) continue;
    const view = {
      type: action.type,
      createdAt: action.createdAt,
      evidence: action.decision.finding.evidence,
    };
    const candidates = credits.filter((c) => !used.has(c.id) && isRefundFor(view, c));
    const back = candidates.reduce((sum, c) => sum + -c.amountCents, 0);
    if (back < expected * REFUND_MATCH_MIN_SHARE) continue;
    // Only the credits this refund needs: two $100 refunds with two $100 credits close both.
    const matches: typeof candidates = [];
    let taken = 0;
    for (const c of candidates) {
      if (taken >= expected) break;
      matches.push(c);
      taken += -c.amountCents;
    }
    for (const c of matches) used.add(c.id);
    const refundCents = Math.min(back, expected);
    const seenOn = matches[matches.length - 1].date;
    // The finding, the action and the event together, from how the action stands now.
    const recorded = await withCase(
      userId,
      action.id,
      async (tx, held) => {
        if (!held) return null;
        const closing = held.state.status !== "done";
        // Once: a second check that saw the same credits finds it recorded.
        const moved = await moveCase(
          tx,
          held,
          {
            type: "refund_seen",
            at: now,
            cents: refundCents,
            seenOn: dayOf(seenOn),
            closed: closing,
          },
          {
            decision: refundCounted(closing, {
              expectedCents: Math.round(expected),
              cameBackCents: back,
              credits: matches.length,
              enoughFromPercent: Math.round(REFUND_MATCH_MIN_SHARE * 100),
            }),
            where: { refundSeenAt: null },
            data: {
              refundSeenAt: seenOn,
              refundCents,
              ...(closing
                ? {
                    completedAt: now,
                    startedAt: action.startedAt ?? now,
                    userTodo: null,
                    agentNextAt: null,
                  }
                : {}),
            },
          },
        );
        if (!moved) return null;
        if (closing) {
          await tx.finding.updateMany({
            where: { id: action.decision.findingId, userId },
            data: { status: FINDING_STATUS.done },
          });
        }
        return { closing };
      },
      client,
    );
    if (!recorded) continue;
    const { closing } = recorded;
    if (closing) {
      const title = String(
        (action.decision.cardSnapshot as { title?: unknown } | null)?.title ?? "Your refund",
      );
      const email = statusEmail("done", title, null);
      if (email && action.user.email) {
        await notify(action.user.email, email).catch((error) =>
          log.error("Refund email failed", { actionId: action.id, error: String(error) }),
        );
      }
    }
    await logAudit(
      SYSTEM_ACTOR,
      "refund_seen",
      { type: "action", id: action.id },
      {
        user_id: userId,
        refund_cents: refundCents,
        closed: closing,
      },
    );
    await note(
      userId,
      action.id,
      `Saw ${formatCents(refundCents)} come back on ${dayOf(seenOn)}${closing ? ": done" : ""}.`,
      client,
    );
    await track(userId, "refund_seen", { action_type: action.type, refund_cents: refundCents });
    confirmed += 1;
  }
  return confirmed;
}

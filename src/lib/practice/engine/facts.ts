import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import type { Snapshot, SnapLine } from "../bill-math";
import type { Progress } from "../jane/decide";
import type { JaneFacts } from "../jane/messages";
import type { Limits } from "../limits";
import { isDeskId, type DeskContext, type DeskId } from "../world/desk-ids";
import type { Offer } from "../jane/offer";
import type { ChargeClass, ClassSource } from "@/config/bills";

// What a practice case knows, kept on its finding's evidence when it starts (codes and figures: the
// desk's id is a code, never its rules), and the bill it was made from, in the practice person's own
// rows.

export type PracticeFacts = {
  desk: DeskId;
  limits: Limits;
  jane: JaneFacts;
  deskCtx: DeskContext;
  // The practice person's copy of the bill the case was made from.
  billId: string;
};

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

// Whether a finding's evidence says it is a practice case.
export const practiceClaimed = (evidence: unknown): boolean =>
  (evidence as { practice?: unknown } | null)?.practice === 1;

// Null when this isn't a practice case's evidence.
export function practiceFactsOf(evidence: unknown, actionId: string): PracticeFacts | null {
  const e = (evidence ?? {}) as Record<string, unknown>;
  const target = num(e.targetCents);
  const accept = num(e.acceptCents);
  const current = num(e.currentCents);
  const billId = str(e.billId);
  if (e.practice !== 1 || !isDeskId(e.desk) || target === null || accept === null) return null;
  if (current === null || billId === null) return null;
  const jane: JaneFacts = {
    businessName: str(e.businessName) ?? "the business",
    vendorName: str(e.merchant) ?? "the vendor",
    accountLast4: str(e.accountLast4),
    serviceAddress: str(e.serviceAddress),
    currentCents: current,
    priceBeforeCents: num(e.priceBeforeCents),
    promoEndedCents: num(e.promoEndedCents),
    paperFeeCents: num(e.paperFeeCents),
  };
  return {
    desk: e.desk,
    limits: { targetCents: target, acceptCents: accept },
    jane,
    deskCtx: {
      seed: actionId,
      currentCents: current,
      priceBeforeCents: jane.priceBeforeCents,
      paperFeeCents: jane.paperFeeCents,
      accountLast4: jane.accountLast4,
      serviceAddress: jane.serviceAddress,
    },
    billId,
  };
}

const day = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

// A bill of the practice person's, as the practice works with it.
export async function loadSnapshot(
  userId: string,
  billId: string,
  client: PrismaClient = defaultClient,
): Promise<Snapshot | null> {
  const db = scopedFor(userId, client);
  const bill = await db.businessBills.findFirst({
    where: { id: billId },
    select: {
      vendorNameOnBill: true,
      accountLast4: true,
      billDate: true,
      periodStart: true,
      periodEnd: true,
      dueDate: true,
      lines: { orderBy: { position: "asc" } },
      services: { select: { serviceAddress: true }, orderBy: { position: "asc" } },
    },
  });
  if (!bill?.billDate) return null;
  return {
    vendorName: bill.vendorNameOnBill ?? "the vendor",
    accountLast4: bill.accountLast4,
    serviceAddress: bill.services.find((s) => s.serviceAddress)?.serviceAddress ?? null,
    billDate: day(bill.billDate)!,
    periodStart: day(bill.periodStart),
    periodEnd: day(bill.periodEnd),
    dueDate: day(bill.dueDate),
    lines: bill.lines.map((l): SnapLine => ({
      position: l.position,
      page: l.page,
      sectionHeading: l.sectionHeading,
      description: l.description,
      quote: l.quote,
      amountCents: l.amountCents,
      isSubtotal: l.isSubtotal,
      periodStart: day(l.periodStart),
      periodEnd: day(l.periodEnd),
      servicePosition: l.servicePosition,
      chargeClass: l.chargeClass as ChargeClass,
      classSource: l.classSource as ClassSource,
    })),
  };
}

// What the diary says of the negotiation so far, and the vendor's latest offer (the figures an
// offer_read event carries, put back into an Offer).
export async function historyOf(
  userId: string,
  actionId: string,
  client: PrismaClient = defaultClient,
): Promise<{ progress: Progress; lastOffer: Offer | null }> {
  const rows = await scopedFor(userId, client).caseEvents.findMany({
    where: { actionId, type: "offer_read" },
    orderBy: { seq: "asc" },
    select: { payload: true },
  });
  const progress: Progress = {
    round: rows.length,
    pushedBackNoContract: false,
    evidenceUsed: false,
    calls: 0,
  };
  let lastOffer: Offer | null = null;
  for (const { payload } of rows) {
    const p = payload as Record<string, unknown>;
    if (p.next === "push_back" && p.angle === "no_contract") progress.pushedBackNoContract = true;
    if (p.next === "push_back" && p.angle === "evidence") progress.evidenceUsed = true;
    if (p.next === "call") {
      progress.calls += 1;
      progress.evidenceUsed = true;
    }
    // What the vendor said before this reply, when Jane pushed back on it: to tell a vendor that
    // won't move.
    progress.lastOffer = null;
    if (p.kind === "offer" && num(p.monthlyCents) !== null) {
      const fee = num(p.feesRemovedCents) ?? 0;
      lastOffer = {
        monthlyCents: num(p.monthlyCents)!,
        months: (num(p.months) ?? 0) || null,
        contractMonths: num(p.contractMonths) ?? 0,
        serviceChange: (p.serviceChange as Offer["serviceChange"]) ?? "none",
        creditCents: num(p.creditCents) ?? 0,
        feesRemoved: p.paperFeeRemoved === true ? [{ code: "paper_bill", cents: fee }] : [],
        leaving: p.tier === "D",
        ...(p.contractUnknown === true ? { contractUnknown: true } : {}),
      };
      if (p.next === "push_back") progress.lastOffer = lastOffer;
    }
  }
  return { progress, lastOffer };
}

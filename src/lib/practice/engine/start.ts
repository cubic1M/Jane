import { createHash } from "node:crypto";
import { PRACTICE_MAX_LIVE_PER_OWNER } from "@/config/negotiation";
import { TRIAL_EMAIL_DOMAIN } from "@/config/trial";
import type { PrismaClient } from "@/generated/prisma/client";
import { startAgent } from "@/lib/agent/run";
import { logAudit } from "@/lib/audit";
import { businessEnabled } from "@/lib/bills/enabled";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { withPersonLock } from "@/lib/person-lock";
import { systemDb } from "@/lib/system-db";
import { removePractice } from "./cleanup";
import { monthlyPriceOf, paperFeeOf } from "../bill-math";
import { checkLimits } from "../limits";
import { newPracticeId, ownerStamp } from "../ids";
import { DESKS, isDeskId } from "../world/desks";

// Starts a practice negotiation for the signed-in owner: a practice person, a copy of the chosen bill
// in their rows, and a case the engine takes on. Nothing leaves Jane: the person is a sample person
// (a trial id), so the agent writes to a practice vendor desk and nothing else. The owner's own bills
// and consumer rows are never touched.

const WHY = "Practice people: made when an owner starts a practice, removed with the trial sweep";

export type StartResult =
  { ok: true; practiceId: string; actionId: string } | { ok: false; why: string };

// How many practice cases of this owner are alive.
export const livePractice = (ownerId: string, client: PrismaClient = defaultClient) =>
  systemDb("Counting an owner's practice people by their id", client).user.count({
    where: { id: { startsWith: ownerStamp(ownerId) } },
  });

export async function startPractice(
  ownerId: string,
  input: { billId: unknown; desk: unknown; targetCents: unknown; acceptCents: unknown },
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<StartResult> {
  // Anything not made here is not a practice: a business case for a real company doesn't exist yet.
  if (!businessEnabled()) return { ok: false, why: "Practice isn't available here." };
  if (typeof input.billId !== "string" || !isDeskId(input.desk)) {
    return { ok: false, why: "Pick a bill and a vendor." };
  }
  const desk = DESKS[input.desk];
  const db = scopedFor(ownerId, client);
  const bill = await db.businessBills.findFirst({
    where: { id: input.billId },
    select: {
      id: true,
      status: true,
      vendorKey: true,
      accountLast4: true,
      billDate: true,
      periodStart: true,
      periodEnd: true,
      dueDate: true,
      checkLevel: true,
      business: { select: { name: true } },
      lines: { orderBy: { position: "asc" } },
      services: { orderBy: { position: "asc" } },
      notes: { orderBy: { position: "asc" } },
      findings: { select: { code: true, amountCents: true } },
    },
  });
  if (!bill || bill.status !== "read" || !bill.billDate || bill.lines.length === 0) {
    return { ok: false, why: "That bill isn't ready to practise on." };
  }
  const lines = bill.lines.map((l) => ({
    amountCents: l.amountCents,
    isSubtotal: l.isSubtotal,
    chargeClass: l.chargeClass as never,
    description: l.description,
  }));
  const currentCents = monthlyPriceOf(lines as never);
  if (currentCents <= 0)
    return { ok: false, why: "That bill has no monthly price to practise on." };
  const checked = checkLimits({
    targetCents: input.targetCents,
    acceptCents: input.acceptCents,
    currentCents,
  });
  if (!checked.ok) return { ok: false, why: checked.why };
  // One start at a time for an owner: the cap is counted inside the lock, and a start that fails
  // midway leaves no one behind.
  const locked = await withPersonLock(
    "practice_start",
    ownerId,
    async (): Promise<StartResult> => {
      if ((await livePractice(ownerId, client)) >= PRACTICE_MAX_LIVE_PER_OWNER) {
        return {
          ok: false,
          why: `You have ${PRACTICE_MAX_LIVE_PER_OWNER} practice cases open. They clear themselves after a day.`,
        };
      }

      const promo = bill.findings.find((f) => f.code === "promo_expired" && f.amountCents > 0);
      const paper = paperFeeOf(lines as never);
      const service = bill.services.find((s) => s.serviceAddress);
      const practiceId = newPracticeId(ownerId);
      await systemDb(WHY, client).user.create({
        data: {
          id: practiceId,
          email: `${practiceId}@${TRIAL_EMAIL_DOMAIN}`,
          name: "Practice vendor desk",
          createdAt: now,
        },
      });
      try {
        const sha = createHash("sha256").update(`practice-first:${practiceId}`).digest("hex");
        const made = await personTransaction(
          practiceId,
          async (tx) => {
            const business = await tx.business.create({
              data: { userId: practiceId, name: `${bill.business.name} (practice)` },
              select: { id: true },
            });
            const copy = await tx.businessBill.create({
              data: {
                userId: practiceId,
                businessId: business.id,
                status: "read",
                checkLevel: bill.checkLevel,
                vendorKey: bill.vendorKey,
                vendorNameOnBill: desk.name,
                accountLast4: bill.accountLast4,
                billDate: bill.billDate,
                periodStart: bill.periodStart,
                periodEnd: bill.periodEnd,
                dueDate: bill.dueDate,
                fileName: `practice:${practiceId}`,
                contentType: "application/x-practice",
                sizeBytes: 0,
                fileSha256: sha,
                readerModel: "practice",
                readAt: now,
              },
              select: { id: true },
            });
            await tx.businessBillLine.createMany({
              data: bill.lines.map((l) => ({
                userId: practiceId,
                billId: copy.id,
                position: l.position,
                page: l.page,
                sectionHeading: l.sectionHeading,
                description: l.description,
                quote: l.quote,
                amountCents: l.amountCents,
                isSubtotal: l.isSubtotal,
                periodStart: l.periodStart,
                periodEnd: l.periodEnd,
                servicePosition: l.servicePosition,
                chargeClass: l.chargeClass,
                classSource: l.classSource,
              })),
            });
            if (bill.services.length > 0) {
              await tx.businessBillService.createMany({
                data: bill.services.map((s) => ({
                  userId: practiceId,
                  billId: copy.id,
                  position: s.position,
                  page: s.page,
                  quote: s.quote,
                  kind: s.kind,
                  name: s.name,
                  speedDownMbps: s.speedDownMbps,
                  speedUpMbps: s.speedUpMbps,
                  lineCount: s.lineCount,
                  serviceAddress: s.serviceAddress,
                })),
              });
            }
            const finding = await tx.finding.create({
              data: {
                userId: practiceId,
                type: "bill_negotiation",
                key: `practice:${practiceId}`,
                title: `Practice: ${desk.name}`,
                annualSavingsCents: Math.max(currentCents - checked.limits.targetCents, 0) * 12,
                confidence: "high",
                status: "approved",
                evidence: {
                  practice: 1,
                  // Who it was made for, in full: the prefix of the id is only a hash of it.
                  ownerId,
                  sourceBillId: bill.id,
                  merchant: desk.name,
                  desk: desk.id,
                  billId: copy.id,
                  businessName: bill.business.name,
                  targetCents: checked.limits.targetCents,
                  acceptCents: checked.limits.acceptCents,
                  currentCents,
                  accountLast4: bill.accountLast4,
                  serviceAddress: service?.serviceAddress ?? null,
                  promoEndedCents: promo?.amountCents ?? null,
                  priceBeforeCents: promo ? currentCents - promo.amountCents : null,
                  paperFeeCents: paper?.amountCents ?? null,
                },
              },
              select: { id: true },
            });
            const decision = await tx.decision.create({
              data: {
                userId: practiceId,
                findingId: finding.id,
                choice: "yes",
                // The whole card, as the team's page reads one.
                cardSnapshot: {
                  findingId: finding.id,
                  findingType: "bill_negotiation",
                  actionType: "negotiate_bill",
                  title: `Practice: ${desk.name}`,
                  explanation:
                    "A practice negotiation. Nothing here reaches a real company: a practice vendor desk answers.",
                  whatChanges: "Nothing outside Jane changes.",
                  annualSavingsCents: Math.max(currentCents - checked.limits.targetCents, 0) * 12,
                  giveUp: "Nothing.",
                  alternatives: [],
                  evidence: [],
                  referralPartner: null,
                  referralDisclosure: null,
                },
                source: "card",
                createdAt: now,
              },
              select: { id: true },
            });
            const action = await tx.action.create({
              data: { userId: practiceId, decisionId: decision.id, type: "negotiate_bill" },
              select: { id: true },
            });
            return { actionId: action.id };
          },
          client,
        );
        await startAgent(practiceId, made.actionId, { client, now, source: "card", once: true });
        await logAudit(
          { type: "user", id: ownerId },
          "practice_case_started",
          { type: "business_bill", id: bill.id },
          { practice_id: practiceId, desk: desk.id },
        );
        return { ok: true, practiceId, actionId: made.actionId };
      } catch (error) {
        await removePractice([practiceId], client);
        throw error;
      }
    },
    { client, wait: true },
  );
  return locked.ran ? locked.value : { ok: false, why: "Another practice is starting. Try again." };
}

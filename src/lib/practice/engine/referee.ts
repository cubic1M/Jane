import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { isoDay } from "@/lib/dates";
import { setStatus, type LoadedAction, type Options } from "@/lib/agent/action";
import type { StepResult } from "@/lib/agent/send";
import { totalChargesOf, type Snapshot } from "../bill-math";
import { DESKS } from "../world/desks";
import { issueNextBill } from "../world/next-bill";
import { verifyNextBill } from "../world/verify";
import { billChoice } from "./choices";
import { historyOf, loadSnapshot, practiceFactsOf } from "./facts";

// The referee's part of a practice case: the vendor issues the next bill, and it is set against what
// was agreed. It knows a vendor's sheet (whether the desk keeps its word), so Jane's side never
// imports it: the agent step is handed this function.

const shaOf = (actionId: string) =>
  createHash("sha256").update(`practice-next:${actionId}`).digest("hex");

// The vendor issues the bill the case woke for, as data; the check sets it against what was agreed.
export async function checkNextBill(
  userId: string,
  action: LoadedAction,
  billId: string,
  {
    client,
    now,
    notify,
  }: { client: PrismaClient; now: Date; notify: NonNullable<Options["notify"]> },
): Promise<StepResult> {
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id)!;
  const current = await loadSnapshot(userId, billId, client);
  const { lastOffer } = await historyOf(userId, action.id, client);
  if (!current || !lastOffer || action.status !== "in_progress") return "skipped";
  const desk = DESKS[facts.desk];
  // The bill is dated the day the case woke for it, which the acceptance fixed; the deal was struck
  // the day the acceptance left.
  const accepted = await scopedFor(userId, client).caseEvents.findFirst({
    where: { actionId: action.id, type: "acceptance_sent" },
    orderBy: { seq: "desc" },
    select: { payload: true, createdAt: true },
  });
  const billOn = (accepted?.payload as { billOn?: unknown } | undefined)?.billOn;
  if (typeof billOn !== "string" || !accepted) return "skipped";
  const next = issueNextBill(current, { desk, offer: lastOffer, billOn });
  await saveNextBill(userId, action.id, billId, next, client, now);
  const verified = verifyNextBill(current, next, {
    agreedCents: lastOffer.monthlyCents,
    acceptedOn: isoDay(accepted.createdAt),
  });
  const done = await setStatus(
    userId,
    action,
    {
      type: "bill_checked",
      result: verified.result,
      oldCents: verified.oldCents,
      newCents: verified.newCents,
      agreedCents: verified.agreedCents,
      ...(lastOffer.months ? { months: lastOffer.months } : {}),
      ...(verified.why ? { why: verified.why } : {}),
    },
    {
      agentNextAt: null,
      userTodo:
        verified.result === "proven"
          ? null
          : "The next bill doesn't show the price that was agreed. See the two bills on this page.",
    },
    { client, now, notify },
    { dedupeKey: `bill_checked:${action.id}`, decision: billChoice(verified) },
  );
  return done ? "sent" : "skipped";
}

const toDate = (day: string | null) => (day ? new Date(`${day}T00:00:00.000Z`) : null);

// Next month's bill, kept in the practice person's own bills, marked as practice: no file, no
// reading. Saved once however often the step runs.
async function saveNextBill(
  userId: string,
  actionId: string,
  firstBillId: string,
  bill: Snapshot,
  client: PrismaClient,
  now: Date,
): Promise<string> {
  const sha = shaOf(actionId);
  return personTransaction(
    userId,
    async (tx) => {
      const had = await tx.businessBill.findFirst({
        where: { userId, fileSha256: sha },
        select: { id: true },
      });
      if (had) return had.id;
      const first = await tx.businessBill.findFirst({
        where: { id: firstBillId, userId },
        select: { businessId: true, vendorKey: true, accountHash: true, checkLevel: true },
      });
      if (!first) throw new Error("The practice bill is gone");
      const made = await tx.businessBill.create({
        data: {
          userId,
          businessId: first.businessId,
          status: "read",
          checkLevel: first.checkLevel,
          vendorKey: first.vendorKey,
          vendorNameOnBill: bill.vendorName,
          accountHash: first.accountHash,
          accountLast4: bill.accountLast4,
          billDate: toDate(bill.billDate),
          periodStart: toDate(bill.periodStart),
          periodEnd: toDate(bill.periodEnd),
          dueDate: toDate(bill.dueDate),
          newChargesCents: totalChargesOf(bill.lines),
          totalDueCents: totalChargesOf(bill.lines),
          fileName: `practice:${actionId}:next`,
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
          userId,
          billId: made.id,
          position: l.position,
          page: l.page,
          sectionHeading: l.sectionHeading,
          description: l.description,
          quote: l.quote,
          amountCents: l.amountCents,
          isSubtotal: l.isSubtotal,
          periodStart: toDate(l.periodStart),
          periodEnd: toDate(l.periodEnd),
          servicePosition: l.servicePosition,
          chargeClass: l.chargeClass,
          classSource: l.classSource,
        })),
      });
      return made.id;
    },
    client,
  );
}

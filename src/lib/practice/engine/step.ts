import { createHash } from "node:crypto";
import { AGENT_FOLLOW_UP_DAYS } from "@/config/agent";
import type { PrismaClient } from "@/generated/prisma/client";
import { goAhead } from "@/lib/case/choices";
import type { CaseEvent } from "@/lib/case/events";
import { DAY_MS } from "@/lib/dates";
import { personTransaction } from "@/lib/db-scoped";
import { setStatus, type LoadedAction, type Options } from "@/lib/agent/action";
import { pendingSend, planSend, type PlannedSend, type StepResult } from "@/lib/agent/send";
import { totalChargesOf, type Snapshot } from "../bill-math";
import { billChoice } from "./choices";
import { historyOf, loadSnapshot, practiceFactsOf } from "./facts";
import { DESKS } from "../world/desks";
import { issueNextBill } from "../world/next-bill";
import { verifyNextBill } from "../world/verify";

// One step of a practice case: its first email, or the check of next month's bill. Everything else
// the agent does comes from a reply or a send job.

type Deps = {
  client: PrismaClient;
  now: Date;
  notify: NonNullable<Options["notify"]>;
  send: (planned: PlannedSend) => Promise<StepResult>;
};

export async function practiceStep(
  userId: string,
  action: LoadedAction,
  { client, now, notify, send }: Deps,
): Promise<StepResult> {
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id);
  if (!facts) throw new Error("This isn't a practice case");
  if (action.agentState === "switching")
    return checkNextBill(userId, action, facts.billId, { client, now, notify });
  if (action.agentState !== "working" || action.agentMessages.length > 0) return "waiting";
  if (await pendingSend(action.id, client)) return "waiting";
  const next = new Date(now.getTime() + AGENT_FOLLOW_UP_DAYS * DAY_MS);
  const planned = await planSend(
    userId,
    action.id,
    {
      event: { type: "request_due", at: now, channel: "email" } as CaseEvent,
      decision: goAhead("email"),
      send: "request",
      data: { agentNextAt: next },
      where: { agentNextAt: action.agentNextAt },
    },
    { client, now },
  );
  return planned ? send(planned) : "waiting";
}

const shaOf = (actionId: string) =>
  createHash("sha256").update(`practice-next:${actionId}`).digest("hex");

// The vendor issues next month's bill, as data; the check sets it against what was agreed.
async function checkNextBill(
  userId: string,
  action: LoadedAction,
  billId: string,
  { client, now, notify }: Omit<Deps, "send">,
): Promise<StepResult> {
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id)!;
  const current = await loadSnapshot(userId, billId, client);
  const { lastOffer } = await historyOf(userId, action.id, client);
  if (!current || !lastOffer || action.status !== "in_progress") return "skipped";
  const desk = DESKS[facts.desk];
  const next = issueNextBill(current, { desk, offer: lastOffer });
  await saveNextBill(userId, action.id, billId, next, client, now);
  const verified = verifyNextBill(current, next, { agreedCents: lastOffer.monthlyCents });
  const done = await setStatus(
    userId,
    action,
    {
      type: "bill_checked",
      result: verified.result,
      oldCents: verified.oldCents,
      newCents: verified.newCents,
      agreedCents: verified.agreedCents,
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

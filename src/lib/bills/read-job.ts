import { JOB_MAX_ATTEMPTS } from "@/config/jobs";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { meteredClaude } from "@/lib/claude-budget";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { todayOf } from "@/lib/today";
import { trackQuietly } from "@/lib/track-quietly";
import { accountHash } from "./account";
import { classifyLine } from "./classify";
import { readBillFile } from "./file";
import { readPdfText } from "./pdf-text";
import { readBill } from "./read";
import { lockBills, rebuildFindingsIn } from "./rebuild";
import { validateReading, type Validated } from "./validate";

// The job that reads one bill: its file is opened, Claude copies it (src/lib/bills/read.ts), plain code
// checks the copy (validate.ts), the rows are saved and the account's findings are made again, all in
// one transaction. It can run twice for one bill (a job can be run again after a crash): a bill that is
// already finished is left alone, and what a second run writes replaces the first's. Never log the
// file or what Claude said: only a reason code, an id, a count.

type Options = {
  client?: PrismaClient;
  now?: Date;
  claude?: ReturnType<typeof meteredClaude>;
  // The person's own day; read from their timezone when not given.
  today?: string;
};

export type ReadJobResult = "gone" | "already" | "read" | "needs_review" | "failed";

const toDate = (day: string | null) => (day ? new Date(`${day}T00:00:00.000Z`) : null);

// A read that can be asked again counts its tries here, in the bill's reason code, so that the job's
// last try ends in `failed` instead of a bill that reads forever.
const tryCount = (reason: string | null) => Number(/^retrying_(\d+)$/.exec(reason ?? "")?.[1] ?? 0);

// A bill ends as `failed` with a reason code (never a message: it could quote the bill), so that its
// owner is offered "try again". Written with the audit row and the findings of its account made again.
export async function failBill(
  userId: string,
  billId: string,
  reason: string,
  {
    client = defaultClient,
    now = new Date(),
    today: given,
  }: Pick<Options, "client" | "now" | "today"> = {},
): Promise<"failed"> {
  const code = reason === "too_long" || reason === "not_a_bill" ? reason : "read_failed";
  const today = given ?? (await todayOf(userId, { client, now }));
  await personTransaction(
    userId,
    async (tx) => {
      await lockBills(tx, userId);
      const bill = await tx.businessBill.findFirst({
        where: { id: billId, userId },
        select: { accountHash: true },
      });
      await tx.businessBill.update({
        where: { id: billId, userId },
        data: { status: "failed", statusReason: code, readAt: now },
      });
      await rebuildFindingsIn(
        tx,
        userId,
        { accountHash: bill?.accountHash ?? null, billId },
        today,
      );
    },
    client,
  );
  await logAudit(
    { type: "user", id: userId },
    "business_bill_failed",
    { type: "business_bill", id: billId },
    { reason },
  );
  await trackQuietly(userId, "business_read_failed", { reason });
  return "failed";
}

// A read that is meant to be asked again (a rate limit, a server error): the job runner tries after a wait.
class AskAgain extends Error {}

export async function readBillJob(
  userId: string,
  billId: string,
  options: Options = {},
): Promise<ReadJobResult> {
  try {
    return await readBillOnce(userId, billId, options);
  } catch (error) {
    if (error instanceof AskAgain) throw error;
    // Anything else (the database, the PDF parser, a bug) counts as a try too: on the job's last one the
    // bill ends as failed, instead of reading for ever. Only a reason code is kept or logged.
    const client = options.client ?? defaultClient;
    const bill = await scopedFor(userId, client)
      .businessBills.findFirst({
        where: { id: billId },
        select: { status: true, statusReason: true },
      })
      .catch(() => null);
    if (!bill || (bill.status !== "reading" && bill.status !== "uploaded")) throw error;
    const tries = tryCount(bill.statusReason) + 1;
    if (tries >= JOB_MAX_ATTEMPTS) {
      await failBill(userId, billId, "unexpected_error", options).catch(() => undefined);
      return "failed";
    }
    await scopedFor(userId, client)
      .businessBills.update({
        where: { id: billId },
        data: { status: "reading", statusReason: `retrying_${tries}` },
      })
      .catch(() => undefined);
    throw error;
  }
}

async function readBillOnce(
  userId: string,
  billId: string,
  {
    client = defaultClient,
    now = new Date(),
    claude = meteredClaude(userId),
    today: givenToday,
  }: Options = {},
): Promise<ReadJobResult> {
  const db = scopedFor(userId, client);
  const bill = await db.businessBills.findFirst({
    where: { id: billId },
    select: { status: true, statusReason: true, accountHash: true },
  });
  if (!bill) return "gone";
  if (bill.status !== "uploaded" && bill.status !== "reading") return "already";
  const tries = tryCount(bill.statusReason);
  await db.businessBills.update({ where: { id: billId }, data: { status: "reading" } });
  const today = givenToday ?? (await todayOf(userId, { client, now }));
  const actor = { type: "user" as const, id: userId };
  const target = { type: "business_bill", id: billId };

  const fail = (reason: string) => failBill(userId, billId, reason, { client, now, today });

  const file = await readBillFile(userId, billId, { client });
  if (!file) return fail("no_file");
  const contentType = file.contentType;
  const pdf = contentType === "application/pdf" ? await readPdfText(file.bytes) : null;

  const outcome = await readBill(
    {
      bytes: file.bytes,
      contentType: contentType as "application/pdf" | "image/jpeg" | "image/png" | "image/webp",
    },
    { claude },
  );
  if (outcome.kind === "unavailable") return fail("unavailable");
  if (outcome.kind === "failed") {
    if (outcome.again && tries + 1 < JOB_MAX_ATTEMPTS) {
      await db.businessBills.update({
        where: { id: billId },
        data: { status: "reading", statusReason: `retrying_${tries + 1}` },
      });
      // The runner tries again after a wait. Only a reason code is in the error.
      throw new AskAgain(`Reading a bill failed: ${outcome.reason}`);
    }
    return fail(outcome.reason);
  }

  const checked = validateReading({ answer: outcome.answer, pdf, contentType, today });
  if (checked.status === "failed") return fail(checked.reason ?? "not_a_bill");

  const hash = checked.account
    ? accountHash(checked.account.normalized, checked.vendorKey ?? "unknown")
    : null;
  // Saved in one transaction that holds the person's lock from its first statement: whether this is the
  // same bill as one already saved is asked there, so two copies of one bill read at the same moment end
  // as one bill and one copy, never as two bills.
  const { status, reason } = await saveReading(userId, billId, checked, {
    hash,
    now,
    today,
    client,
    model: outcome.model,
  });
  await logAudit(actor, "business_bill_read", target, {
    model: outcome.model,
    status,
    reason,
    check_level: checked.checkLevel,
    lines: checked.lines.length,
  });
  await trackQuietly(userId, status === "read" ? "business_read_ok" : "business_read_failed", {
    status,
    reason,
  });
  return status === "read" ? "read" : "needs_review";
}

async function saveReading(
  userId: string,
  billId: string,
  v: Validated,
  o: {
    hash: string | null;
    now: Date;
    today: string;
    client: PrismaClient;
    model: string;
  },
): Promise<{ status: string; reason: string | null }> {
  return personTransaction(
    userId,
    async (tx) => {
      // First, before any row is read or written (src/lib/bills/rebuild.ts says why).
      await lockBills(tx, userId);
      // The same bill uploaded twice (a file saved again, not the same bytes): the second makes no
      // findings. Two invoices on one account can share a date (internet and voice), so a date alone is not
      // the same bill: when both print an invoice number it must be the same one, and when they do not, the
      // charges must be the same too.
      const others =
        v.billDate && o.hash
          ? await tx.businessBill.findMany({
              where: {
                userId,
                id: { not: billId },
                accountHash: o.hash,
                OR: [
                  { billDate: toDate(v.billDate) },
                  ...(v.invoiceNumber ? [{ invoiceNumber: v.invoiceNumber }] : []),
                ],
              },
              select: {
                invoiceNumber: true,
                billDate: true,
                newChargesCents: true,
                totalDueCents: true,
              },
            })
          : [];
      const twin = others.some((other) => {
        if (v.invoiceNumber && other.invoiceNumber === v.invoiceNumber) return true;
        if (other.billDate?.toISOString().slice(0, 10) !== v.billDate) return false;
        if (other.invoiceNumber !== null && v.invoiceNumber !== null) return false;
        return (
          other.newChargesCents !== null &&
          other.newChargesCents === v.newChargesCents &&
          other.totalDueCents === v.totalDueCents
        );
      });
      const status = twin ? "needs_review" : v.status;
      const reason = twin ? "same_bill_twice" : v.reason;
      const old = await tx.businessBill.findFirst({
        where: { id: billId, userId },
        select: { accountHash: true },
      });
      // A second run replaces what the first wrote.
      await tx.businessBillLine.deleteMany({ where: { billId, userId } });
      await tx.businessBillService.deleteMany({ where: { billId, userId } });
      await tx.businessBillNote.deleteMany({ where: { billId, userId } });
      await tx.businessBill.update({
        where: { id: billId, userId },
        data: {
          status,
          statusReason: reason,
          checkLevel: v.checkLevel,
          vendorKey: v.vendorKey,
          vendorNameOnBill: v.vendorNameOnBill,
          accountHash: o.hash,
          accountLast4: v.account?.last4 ?? null,
          invoiceNumber: v.invoiceNumber,
          billDate: toDate(v.billDate),
          periodStart: toDate(v.periodStart),
          periodEnd: toDate(v.periodEnd),
          dueDate: toDate(v.dueDate),
          contractEndDate: toDate(v.contractEndDate),
          previousBalanceCents: v.previousBalanceCents,
          paymentsCents: v.paymentsCents,
          newChargesCents: v.newChargesCents,
          totalDueCents: v.totalDueCents,
          pageCount: v.pageCount,
          readerModel: o.model,
          readAt: o.now,
        },
      });
      await tx.businessBillLine.createMany({
        data: v.lines.map((l) => {
          const c = classifyLine(l, v.vendorKey);
          return {
            userId,
            billId,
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
            chargeClass: c.chargeClass,
            classSource: c.source,
            quoteLevel: l.quoteLevel,
            sourceUrl: c.sourceUrl,
          };
        }),
      });
      if (v.services.length > 0) {
        await tx.businessBillService.createMany({
          data: v.services.map((s) => ({ userId, billId, ...s })),
        });
      }
      if (v.notes.length > 0) {
        await tx.businessBillNote.createMany({
          data: v.notes.map((n) => ({ userId, billId, ...n, onDate: toDate(n.onDate) })),
        });
      }
      // The account the bill was in before (a re-read can move it) and the one it is in now.
      if (old?.accountHash && old.accountHash !== o.hash) {
        await rebuildFindingsIn(
          tx,
          userId,
          { accountHash: old.accountHash, billId: null },
          o.today,
        );
      }
      await rebuildFindingsIn(tx, userId, { accountHash: o.hash, billId }, o.today);
      return { status, reason };
    },
    o.client,
  );
}

import { createHash } from "node:crypto";
import { BILL_MAX_PAGES, RETRY_REFUSED_REASONS } from "@/config/bills";
import { MAX_DOCUMENT_TOTAL_BYTES } from "@/config/documents";
import { SAMPLE_NO_DOCUMENTS } from "@/config/statement-trial";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { trackQuietly } from "@/lib/track-quietly";
import { encryptBytes } from "@/lib/crypto";
import { db as defaultClient } from "@/lib/db";
import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { checkUpload, type UploadFile } from "@/lib/documents/validate";
import { enqueueJob } from "@/lib/jobs";
import { freshSwitches } from "@/lib/ops-switches";
import { isTrialUser } from "@/lib/trial-ids";
import { pdfPageCount } from "./pdf-text";

// A business gives Jane one bill: checked as any upload is (its real type from its first bytes, 4 MB,
// not empty, the upload switch), kept encrypted, and read by a job. The same file twice opens the first
// instead of reading it again. Never log the file, its name or what it says.

type Options = { client?: PrismaClient; now?: Date };

export type BillUpload =
  { ok: true; id: string; existing: boolean; jobId: string | null } | { ok: false; error: string };

const PRISMA_UNIQUE = "P2002";

export async function addBill(
  userId: string,
  upload: { file: UploadFile; bytes: Uint8Array },
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<BillUpload> {
  if (isTrialUser(userId)) return { ok: false, error: SAMPLE_NO_DOCUMENTS };
  const db = scopedFor(userId, client);
  await freshSwitches();
  const check = checkUpload(upload.file, upload.bytes, await db.businessBills.count());
  if (!check.ok) return check;

  const sha = createHash("sha256").update(upload.bytes).digest("hex");
  const same = await db.businessBills.findFirst({
    where: { fileSha256: sha },
    select: { id: true },
  });
  if (same) return { ok: true, id: same.id, existing: true, jobId: null };

  const { _sum: kept } = await db.businessBills.aggregate({ _sum: { sizeBytes: true } });
  if ((kept.sizeBytes ?? 0) + upload.bytes.length > MAX_DOCUMENT_TOTAL_BYTES) {
    return {
      ok: false,
      error: "You're keeping as many bills as Jane has room for. Delete one to add another.",
    };
  }
  // A PDF that won't open is let through (it is read as a scan); one that opens and is too long is not.
  if (check.contentType === "application/pdf") {
    const pages = await pdfPageCount(upload.bytes);
    if (pages !== null && pages > BILL_MAX_PAGES) {
      return {
        ok: false,
        error: `That bill has ${pages} pages. Jane reads bills of up to ${BILL_MAX_PAGES} pages for now.`,
      };
    }
  }

  let billId: string;
  try {
    billId = await personTransaction(
      userId,
      async (tx) => {
        // The person's one business is found or made under a lock held to the end of this transaction:
        // two first uploads at the same moment would otherwise each find none and each make one. (Not the
        // lock that puts a person's bills together, src/lib/bills/rebuild.ts: this transaction never takes it.)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`business:${userId}`}, 0))::text`;
        const business =
          (await tx.business.findFirst({ where: { userId }, select: { id: true } })) ??
          (await tx.business.create({
            data: { userId, name: "My business" },
            select: { id: true },
          }));
        const bill = await tx.businessBill.create({
          data: {
            userId,
            businessId: business.id,
            fileName: check.fileName,
            contentType: check.contentType,
            sizeBytes: upload.bytes.length,
            fileSha256: sha,
            uploadedAt: now,
          },
          select: { id: true },
        });
        await tx.businessBillFile.create({
          data: { userId, billId: bill.id, encryptedBytes: encryptBytes(upload.bytes) },
        });
        return bill.id;
      },
      client,
    );
  } catch (error) {
    // Two uploads of the same file at once: the second opens the first.
    if ((error as { code?: unknown } | null)?.code === PRISMA_UNIQUE) {
      const first = await db.businessBills.findFirst({
        where: { fileSha256: sha },
        select: { id: true },
      });
      if (first) return { ok: true, id: first.id, existing: true, jobId: null };
    }
    throw error;
  }

  await logAudit(
    { type: "user", id: userId },
    "business_bill_uploaded",
    { type: "business_bill", id: billId },
    {
      content_type: check.contentType,
      size_bytes: upload.bytes.length,
    },
  );
  await trackQuietly(userId, "business_upload_started");
  const jobId = await enqueueJob("bill_read", { userId, billId }, { client, now });
  return { ok: true, id: billId, existing: false, jobId };
}

// A bill that failed, read again: back to the start, with a new job. Only the owner's, only a failed
// one (a read that is finished or running is left alone), and not one that failed for a reason a second
// read can not change (not a bill, too long): that would only send the whole file to Claude again.
export async function retryBill(
  userId: string,
  billId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<{ ok: boolean; jobId: string | null }> {
  const { count } = await scopedFor(userId, client).businessBills.updateMany({
    where: {
      id: billId,
      status: "failed",
      OR: [{ statusReason: null }, { statusReason: { notIn: [...RETRY_REFUSED_REASONS] } }],
    },
    data: { status: "uploaded", statusReason: null },
  });
  if (count === 0) return { ok: false, jobId: null };
  return { ok: true, jobId: await enqueueJob("bill_read", { userId, billId }, { client, now }) };
}

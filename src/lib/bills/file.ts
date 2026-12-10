import type { PrismaClient } from "@/generated/prisma/client";
import { decryptBytes } from "@/lib/crypto";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";

// The uploaded file is in its own table (business_bill_files), so that no list of bills, report or
// page can select it. This is the only code that reads it (a test checks that no other file names the
// table). Callers that show the file to its owner write the audit row themselves.

export async function readBillFile(
  userId: string,
  billId: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<{ fileName: string; contentType: string; bytes: Buffer } | null> {
  const db = scopedFor(userId, client);
  const bill = await db.businessBills.findFirst({
    where: { id: billId },
    select: { fileName: true, contentType: true },
  });
  if (!bill) return null;
  const file = await db.businessBillFiles.findFirst({
    where: { billId },
    select: { encryptedBytes: true },
  });
  if (!file) return null;
  return { ...bill, bytes: decryptBytes(file.encryptedBytes) };
}

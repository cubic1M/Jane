import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { systemDb } from "@/lib/system-db";
import { SNAPSHOT } from "../rule-fixtures";

// A signed-in owner with one read business bill and the findings the bill check made of it, for the
// practice's tests and its pictures: the made-up bill in rule-fixtures.ts, written the way the bill
// check writes a read one. Through the system door: this is made-up data for tests and pictures only.

export type SeededOwner = { ownerId: string; businessId: string; billId: string };

export async function seedOwner(
  client: PrismaClient,
  name = "Springfield Dental",
  { promotion = true }: { promotion?: boolean } = {},
): Promise<SeededOwner> {
  const db = systemDb(
    "Making a made-up owner and bill for the practice's tests and pictures",
    client,
  );
  const user = await db.user.create({
    data: { email: `practice-owner-${crypto.randomUUID()}@example.com`, name: "Owner" },
  });
  const business = await db.business.create({ data: { userId: user.id, name } });
  const bill = await db.businessBill.create({
    data: {
      userId: user.id,
      businessId: business.id,
      status: "read",
      checkLevel: "text_checked",
      vendorKey: null,
      vendorNameOnBill: SNAPSHOT.vendorName,
      accountLast4: SNAPSHOT.accountLast4,
      billDate: new Date(`${SNAPSHOT.billDate}T00:00:00Z`),
      periodStart: new Date(`${SNAPSHOT.periodStart}T00:00:00Z`),
      periodEnd: new Date(`${SNAPSHOT.periodEnd}T00:00:00Z`),
      dueDate: new Date(`${SNAPSHOT.dueDate}T00:00:00Z`),
      fileName: "bill.pdf",
      contentType: "application/pdf",
      sizeBytes: 1000,
      fileSha256: createHash("sha256").update(crypto.randomUUID()).digest("hex"),
    },
  });
  await db.businessBillLine.createMany({
    data: SNAPSHOT.lines.map((l) => ({
      userId: user.id,
      billId: bill.id,
      position: l.position,
      page: l.page,
      sectionHeading: l.sectionHeading,
      description: l.description,
      quote: l.quote,
      amountCents: l.amountCents,
      isSubtotal: l.isSubtotal,
      periodStart: l.periodStart ? new Date(`${l.periodStart}T00:00:00Z`) : null,
      periodEnd: l.periodEnd ? new Date(`${l.periodEnd}T00:00:00Z`) : null,
      servicePosition: l.servicePosition,
      chargeClass: l.chargeClass,
      classSource: l.classSource,
    })),
  });
  await db.businessBillService.create({
    data: {
      userId: user.id,
      billId: bill.id,
      position: 1,
      page: 1,
      quote: "Business Internet 500",
      kind: "internet",
      name: "Business Internet 500",
      serviceAddress: SNAPSHOT.serviceAddress,
    },
  });
  if (promotion)
    await db.businessBillFinding.create({
      data: {
        userId: user.id,
        billId: bill.id,
        code: "promo_expired",
        kind: "cost_ahead",
        amountCents: 1000,
        per: "month",
        confidencePct: 90,
        lineIds: [],
        noteIds: [],
        facts: {},
        ruleVersion: 1,
      },
    });
  return { ownerId: user.id, businessId: business.id, billId: bill.id };
}

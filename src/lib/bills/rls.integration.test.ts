import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { scopedFor } from "@/lib/db-scoped";

// The bill check's tables against a real, migrated Postgres: one person's bill, its lines, services,
// notes, findings and file are invisible to another, and another cannot change or delete them
// (docs/security/rls.md). The generic walk in src/lib/rls.integration.test.ts covers every table;
// this one names these.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the bill check's tables, row by row", () => {
  let owner: PrismaClient;
  let alice: { userId: string; billId: string };
  let bob: { userId: string; billId: string };
  const suffix = crypto.randomUUID();

  async function seed(name: string) {
    const user = await owner.user.create({
      data: { email: `bills-${name}-${suffix}@example.com` },
    });
    const business = await owner.business.create({
      data: { userId: user.id, name: `${name}'s shop` },
    });
    const bill = await owner.businessBill.create({
      data: {
        userId: user.id,
        businessId: business.id,
        fileName: "bill.pdf",
        contentType: "application/pdf",
        sizeBytes: 10,
        fileSha256: `sha-${name}-${suffix}`,
      },
    });
    const common = { userId: user.id, billId: bill.id };
    await owner.businessBillFile.create({
      data: { ...common, encryptedBytes: Buffer.from("v1-not-a-real-file") },
    });
    await owner.businessBillLine.create({
      data: {
        ...common,
        position: 0,
        page: 1,
        sectionHeading: "Monthly charges",
        description: "Internet",
        quote: "Internet 12.00",
        amountCents: 1200,
        chargeClass: "recurring",
        classSource: "heading",
      },
    });
    await owner.businessBillService.create({
      data: { ...common, position: 0, page: 1, quote: "Internet", kind: "internet" },
    });
    await owner.businessBillNote.create({
      data: { ...common, position: 0, page: 1, quote: "Promotion ends", kind: "promo_end" },
    });
    await owner.businessBillFinding.create({
      data: {
        ...common,
        code: "late_fee",
        kind: "check",
        per: "once",
        confidencePct: 90,
        ruleVersion: 1,
      },
    });
    return { userId: user.id, billId: bill.id };
  }

  beforeAll(async () => {
    owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    alice = await seed("alice");
    bob = await seed("bob");
  });

  afterAll(async () => {
    await owner.user.deleteMany({ where: { id: { in: [alice.userId, bob.userId] } } });
    await owner.$disconnect();
  });

  it("shows a person their own rows in every table", async () => {
    const db = scopedFor(alice.userId, owner);
    expect(await db.businesses.count()).toBe(1);
    expect(await db.businessBills.count()).toBe(1);
    expect(await db.businessBillFiles.count()).toBe(1);
    expect(await db.businessBillLines.count()).toBe(1);
    expect(await db.businessBillServices.count()).toBe(1);
    expect(await db.businessBillNotes.count()).toBe(1);
    expect(await db.businessBillFindings.count()).toBe(1);
  });

  it("shows another person none of them, even when asked for by id", async () => {
    const db = scopedFor(bob.userId, owner);
    const asked = { where: { billId: alice.billId } };
    expect(await db.businessBills.findFirst({ where: { id: alice.billId } })).toBeNull();
    expect(await db.businessBillFiles.findFirst(asked)).toBeNull();
    expect(await db.businessBillLines.findMany(asked)).toEqual([]);
    expect(await db.businessBillServices.findMany(asked)).toEqual([]);
    expect(await db.businessBillNotes.findMany(asked)).toEqual([]);
    expect(await db.businessBillFindings.findMany(asked)).toEqual([]);
  });

  it("lets another person neither change nor delete them", async () => {
    const db = scopedFor(bob.userId, owner);
    const asked = { billId: alice.billId };
    expect(
      (
        await db.businessBills.updateMany({
          where: { id: alice.billId },
          data: { status: "failed" },
        })
      ).count,
    ).toBe(0);
    expect((await db.businessBillLines.updateMany({ where: asked, data: { page: 9 } })).count).toBe(
      0,
    );
    expect((await db.businessBillFindings.deleteMany({ where: asked })).count).toBe(0);
    expect((await db.businessBillFiles.deleteMany({ where: asked })).count).toBe(0);
    expect((await db.businessBills.deleteMany({ where: { id: alice.billId } })).count).toBe(0);
    const still = await owner.businessBill.findUnique({ where: { id: alice.billId } });
    expect(still?.status).toBe("uploaded");
  });

  it("refuses to write a row for someone else", async () => {
    const db = scopedFor(bob.userId, owner);
    // The helper writes bob's own id over whatever is asked, so the bill lands on bob, not alice.
    const business = await db.businesses.create({
      data: { userId: alice.userId, name: "mine" } as never,
    });
    expect(business.userId).toBe(bob.userId);
  });

  it("takes a bill's rows with the bill", async () => {
    const extra = await seed("carol");
    await owner.businessBill.delete({ where: { id: extra.billId } });
    for (const table of [
      owner.businessBillFile,
      owner.businessBillLine,
      owner.businessBillService,
      owner.businessBillNote,
      owner.businessBillFinding,
    ] as unknown as { count: (a: object) => Promise<number> }[]) {
      expect(await table.count({ where: { billId: extra.billId } })).toBe(0);
    }
    await owner.user.delete({ where: { id: extra.userId } });
  });
});

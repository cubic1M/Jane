import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { scopedFor } from "@/lib/db-scoped";

// The permission letters table against a real, migrated Postgres: a person's letter is invisible to
// another, a signed letter cannot be changed (only ended, once), and it goes with its person but not
// with its bill (docs/security/rls.md; the trigger in the migration).

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the permission letters table, row by row", () => {
  let owner: PrismaClient;
  const suffix = crypto.randomUUID();
  const made: string[] = [];

  async function seed(name: string) {
    const user = await owner.user.create({
      data: { email: `letters-${name}-${suffix}@example.com` },
    });
    made.push(user.id);
    const business = await owner.business.create({ data: { userId: user.id, name: `${name} Co` } });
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
    const letter = await owner.permissionLetter.create({
      data: {
        userId: user.id,
        businessId: business.id,
        billId: bill.id,
        vendorKey: "comcast",
        vendorName: "Comcast Business",
        accountHash: `h1:k:${name}`,
        accountLast4: "0931",
        accountNumberEnc: "v1.not.a.real.value",
        businessName: `${name} Co`,
        businessAddress: "1 Main St",
        signerName: "Pat Owner",
        signerTitle: "Owner",
        signerSignInEmail: `letters-${name}-${suffix}@example.com`,
        contactPhone: "415-555-0100",
        contactEmail: "pat@example.com",
        agentLegalName: "",
        agentAddress: "",
        agentPhone: "",
        agentEmail: "",
        templateVersion: "1",
        text: "The letter {ACCOUNT}",
        textSha256: "0".repeat(64),
        signedAt: new Date("2026-12-10T18:00:00Z"),
        signedOn: new Date("2026-12-10"),
        expiresOn: new Date("2027-03-09"),
      },
    });
    return { userId: user.id, billId: bill.id, businessId: business.id, letterId: letter.id };
  }
  let alice: Awaited<ReturnType<typeof seed>>;
  let bob: Awaited<ReturnType<typeof seed>>;

  beforeAll(async () => {
    owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    alice = await seed("alice");
    bob = await seed("bob");
  });
  afterAll(async () => {
    await owner.user.deleteMany({ where: { id: { in: made } } });
    await owner.$disconnect();
  });

  it("shows a person their own letter and another person none, even asked for by id", async () => {
    expect(await scopedFor(alice.userId, owner).permissionLetters.count()).toBe(1);
    const asked = { where: { id: alice.letterId } };
    expect(await scopedFor(bob.userId, owner).permissionLetters.findFirst(asked)).toBeNull();
  });

  it("lets another person not end it", async () => {
    const ended = await scopedFor(bob.userId, owner).permissionLetters.updateMany({
      where: { id: alice.letterId },
      data: { revokedAt: new Date(), revokedOn: new Date("2026-12-11") },
    });
    expect(ended.count).toBe(0);
  });

  it("refuses to change anything that was signed", async () => {
    for (const data of [
      { text: "another text" },
      { textSha256: "1".repeat(64) },
      { accountNumberEnc: "other" },
      { expiresOn: new Date("2030-01-01") },
      { signerName: "Someone Else" },
    ]) {
      await expect(
        owner.permissionLetter.update({ where: { id: alice.letterId }, data }),
      ).rejects.toThrow(/never changed/);
    }
  });

  it("ends once, with the moment and the day together, and no more", async () => {
    const db = scopedFor(alice.userId, owner);
    const first = await db.permissionLetters.updateMany({
      where: { id: alice.letterId, revokedAt: null },
      data: { revokedAt: new Date("2026-12-11T10:00:00Z"), revokedOn: new Date("2026-12-11") },
    });
    expect(first.count).toBe(1);
    await expect(
      owner.permissionLetter.update({
        where: { id: alice.letterId },
        data: { revokedAt: new Date("2026-12-12T10:00:00Z"), revokedOn: new Date("2026-12-12") },
      }),
    ).rejects.toThrow(/ended once/);
    await expect(
      owner.permissionLetter.update({
        where: { id: alice.letterId },
        data: { revokedAt: null, revokedOn: null },
      }),
    ).rejects.toThrow(/ended once/);
    // The same call again finds nothing left to end.
    const again = await db.permissionLetters.updateMany({
      where: { id: alice.letterId, revokedAt: null },
      data: { revokedAt: new Date(), revokedOn: new Date("2026-12-12") },
    });
    expect(again.count).toBe(0);
  });

  it("will not end with only one of the two", async () => {
    await expect(
      owner.permissionLetter.update({
        where: { id: bob.letterId },
        data: { revokedAt: new Date() },
      }),
    ).rejects.toThrow(/revoked_both/);
  });

  it("is never deleted on its own", async () => {
    await expect(owner.permissionLetter.delete({ where: { id: bob.letterId } })).rejects.toThrow(
      /never deleted/,
    );
  });

  it("stays when its bill is deleted, with no bill, and goes with its person", async () => {
    const carol = await seed("carol");
    await owner.businessBill.delete({ where: { id: carol.billId } });
    const kept = await owner.permissionLetter.findUnique({ where: { id: carol.letterId } });
    expect(kept?.billId).toBeNull();
    expect(kept?.text).toBe("The letter {ACCOUNT}");
    await owner.user.delete({ where: { id: carol.userId } });
    expect(await owner.permissionLetter.findUnique({ where: { id: carol.letterId } })).toBeNull();
  });
});

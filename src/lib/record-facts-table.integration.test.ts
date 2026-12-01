import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { scopedFor } from "@/lib/db-scoped";

// The record_facts table (prefill system, build step 1): one row per person, subject, key and
// origin; the person's scoped client sees only their own rows; the download holds them; the rows go
// with the person. Nothing writes the table yet; the code that does is the next PR.

const url = process.env.TEST_DATABASE_URL;

const row = (userId: string, over: Record<string, unknown> = {}) => ({
  userId,
  area: "merchant",
  subjectKind: "merchant",
  subjectKey: "streamflix",
  key: "merchant.account_email",
  value: { v: "priya@example.com" },
  origin: "told",
  asOf: new Date("2026-12-01T00:00:00Z"),
  confidence: 100,
  sourceRef: "fill:cancel-subscription-email:account_email",
  ...over,
});

describe.runIf(url)("record_facts", () => {
  let client: PrismaClient;
  const created: string[] = [];
  const person = async () => {
    const user = await client.user.create({
      data: { email: `record-facts-table-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  it("holds one row per person, subject, key and origin", async () => {
    const id = await person();
    await client.recordFact.create({ data: row(id) });
    await expect(client.recordFact.create({ data: row(id) })).rejects.toThrow();
    // Another origin, another subject and another key are each a row of their own.
    await client.recordFact.create({ data: row(id, { origin: "account" }) });
    await client.recordFact.create({ data: row(id, { subjectKey: "hulu" }) });
    await client.recordFact.create({ data: row(id, { key: "merchant.support_email" }) });
    expect(await client.recordFact.count({ where: { userId: id } })).toBe(4);
  });

  it("shows a person only their own rows through the scoped client", async () => {
    const a = await person();
    const b = await person();
    await client.recordFact.create({ data: row(a) });
    await client.recordFact.create({ data: row(b) });
    const mine = await scopedFor(a, client).recordFacts.findMany();
    expect(mine.map((r) => r.userId)).toEqual([a]);
  });

  it("is in the download of its own person and nobody else's", async () => {
    const mine = await person();
    const other = await person();
    await client.recordFact.create({ data: row(mine, { subjectKey: "mine-only" }) });
    await client.recordFact.create({ data: row(other, { subjectKey: "other-only" }) });
    const file = await exportUserData(mine, { client });
    expect(file.everythingElse.recordFacts).toEqual([
      expect.objectContaining({ subjectKey: "mine-only", key: "merchant.account_email" }),
    ]);
    expect(JSON.stringify(file)).not.toContain("other-only");
  });

  it("goes with the person when the account is deleted", async () => {
    const id = await person();
    await client.recordFact.create({ data: row(id) });
    await client.recordFact.create({ data: row(id, { area: "bank", subjectKind: "bank" }) });
    await deleteAllData(id, { client });
    expect(await client.user.count({ where: { id } })).toBe(0);
    expect(await client.recordFact.count({ where: { userId: id } })).toBe(0);
  });
});

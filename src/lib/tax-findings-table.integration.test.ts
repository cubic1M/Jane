import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { scopedFor } from "@/lib/db-scoped";

// The tax_findings table (tax roadmap 1.8, step T12): one row per person, tax year and rule; the
// person's scoped client sees only their own rows; the rows go with the person.

const url = process.env.TEST_DATABASE_URL;

const row = (userId: string, ruleId: string, taxYear = 2026) => ({
  userId,
  taxYear,
  ruleId,
  ruleVersion: 1,
  paramsVersion: "p1",
  fingerprint: "f".repeat(64),
  outcome: "unknown",
  claimant: "self",
  amountLowCents: 0,
  amountHighCents: 250_000,
  missing: ["self/person.half_time"],
  trace: { figure: null, read: [], failed: null },
  lastEvaluatedAt: new Date("2026-11-29T12:00:00Z"),
});

describe.runIf(url)("tax_findings", () => {
  let client: PrismaClient;
  const created: string[] = [];
  const person = async () => {
    const user = await client.user.create({
      data: { email: `tax-findings-table-${crypto.randomUUID()}@example.com` },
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

  it("holds one row per person, year and rule, and a second year is a second row", async () => {
    const id = await person();
    await client.taxFinding.create({ data: row(id, "toy.student") });
    await expect(client.taxFinding.create({ data: row(id, "toy.student") })).rejects.toThrow();
    await client.taxFinding.create({ data: row(id, "toy.student", 2027) });
    expect(await client.taxFinding.count({ where: { userId: id } })).toBe(2);
  });

  it("shows a person only their own rows through the scoped client", async () => {
    const a = await person();
    const b = await person();
    await client.taxFinding.create({ data: row(a, "toy.child") });
    await client.taxFinding.create({ data: row(b, "toy.child") });
    const mine = await scopedFor(a, client).taxFindings.findMany();
    expect(mine.map((r) => r.userId)).toEqual([a]);
  });

  it("goes with the person", async () => {
    const id = await person();
    await client.taxFinding.create({ data: row(id, "toy.child") });
    await client.user.delete({ where: { id } });
    expect(await client.taxFinding.count({ where: { userId: id } })).toBe(0);
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { recordJoinConsents } from "./consent";

// Saves of the same person's boxes arriving together (two tabs, a double press, a retry). Runs
// against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

const FROM = { ip: null, userAgent: null };
const NUMBERS = ["+16505550101", "+16505550102", "+16505550103", "+16505550104"];

describe.runIf(url)("the sign-up page's consents saved at once", () => {
  let client: PrismaClient;
  const created: string[] = [];
  const person = async () => {
    const user = await client.user.create({
      data: { email: `join-race-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
    await client.analyticsEvent.deleteMany({ where: { userId: { in: created } } });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  it.each([2, 4])("leave one standing pair when %i first saves run together", async (together) => {
    for (let trial = 0; trial < 8; trial++) {
      const id = await person();
      await Promise.all(
        NUMBERS.slice(0, together).map((phone) => recordJoinConsents(id, phone, FROM, { client })),
      );
      const standing = await client.joinConsent.findMany({
        where: { userId: id, revokedAt: null },
      });
      expect(standing.map((r) => r.kind).sort()).toEqual(["contact", "texts"]);
      expect(await client.joinConsent.count({ where: { userId: id } })).toBe(together * 2);
    }
  });

  it("don't make one person wait for another", async () => {
    const [mine, theirs] = [await person(), await person()];
    await Promise.all([
      recordJoinConsents(mine, NUMBERS[0]!, FROM, { client }),
      recordJoinConsents(theirs, NUMBERS[1]!, FROM, { client }),
    ]);
    for (const id of [mine, theirs]) {
      expect(await client.joinConsent.count({ where: { userId: id, revokedAt: null } })).toBe(2);
    }
  });
});

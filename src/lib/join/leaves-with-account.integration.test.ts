import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { JOIN_BOXES, JOIN_CONSENT_VERSION } from "@/config/join";
import { PrismaClient } from "@/generated/prisma/client";
import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { AS_SYSTEM_SQL } from "@/lib/rls";
import { recordJoinConsents } from "./consent";

// What /privacy says of the sign-up page's mobile number: it and the ticked boxes are in "Download
// my data", earlier numbers among them, and all of it goes when the account is deleted. Runs
// against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});

// Numbers of this run's own, so a search of the whole database can only find what it saved.
const tail = () => String(Math.floor(1000 + Math.random() * 9000));
const OLD = `+1650556${tail()}`;
const NEW = `+1650557${tail()}`;

describe.runIf(url)("the sign-up page's number, downloaded and deleted", () => {
  let client: PrismaClient;
  let userId = "";

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    const user = await client.user.create({
      data: { email: `join-leaves-${crypto.randomUUID()}@example.com` },
    });
    userId = user.id;
    const from = { ip: "203.0.113.9", userAgent: "test browser" };
    await recordJoinConsents(userId, OLD, from, { client });
    await recordJoinConsents(userId, NEW, from, { client });
  });
  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { actorId: userId } });
    await client.analyticsEvent.deleteMany({ where: { userId } });
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
  });

  // Every table holding either number anywhere in a row, looked for as the system, which reads
  // across people.
  async function tablesHolding() {
    const reader = new Client({ connectionString: url });
    await reader.connect();
    try {
      await reader.query("BEGIN");
      await reader.query(AS_SYSTEM_SQL);
      // Prisma's own list of migrations isn't the app's to read, and holds nobody's anything.
      const tables = await reader.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '\\_%'",
      );
      expect(tables.rowCount).toBeGreaterThan(100);
      const found: string[] = [];
      for (const { tablename } of tables.rows) {
        const { rowCount } = await reader.query(
          `SELECT 1 FROM "${tablename}" whole_row
           WHERE row_to_json(whole_row)::text LIKE $1 OR row_to_json(whole_row)::text LIKE $2
           LIMIT 1`,
          [`%${OLD.slice(2)}%`, `%${NEW.slice(2)}%`],
        );
        if (rowCount) found.push(tablename);
      }
      return found;
    } finally {
      await reader.end();
    }
  }

  it("is stored with the texts permission only, and nowhere else", async () => {
    expect(await tablesHolding()).toEqual(["join_consents"]);
    const rows = await client.joinConsent.findMany({ where: { userId, kind: "contact" } });
    expect(rows.map((r) => r.phone)).toEqual([null, null]);
  });

  it("is in Download my data with the words ticked, the replaced number too", async () => {
    const { everythingElse } = await exportUserData(userId, { client });
    const consents = everythingElse.joinConsents as Record<string, unknown>[];
    expect(consents).toHaveLength(4);
    const texts = consents.filter((c) => c.kind === "texts");
    expect(texts.map((c) => c.phone).sort()).toEqual([OLD, NEW].sort());
    expect(texts.filter((c) => c.revokedAt === null).map((c) => c.phone)).toEqual([NEW]);
    expect(texts[0]).toMatchObject({
      shownText: JOIN_BOXES.texts,
      textVersion: JOIN_CONSENT_VERSION,
      ip: "203.0.113.9",
      userAgent: "test browser",
      grantedAt: expect.any(Date),
    });
  });

  it("goes when the account is deleted, from every table", async () => {
    await deleteAllData(userId, { client, api: {} as PlaidApi });
    expect(await tablesHolding()).toEqual([]);
    expect(await client.joinConsent.count({ where: { userId } })).toBe(0);
  });
});

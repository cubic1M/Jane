import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { recordJoinConsents } from "./consent";

// Every consent is in the audit log, so the rows and their entries are saved together or not at
// all. Runs against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;

// The real audit log, with a switch that makes the entry for a chosen box fail.
const failing = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { box: null as string | null };
});
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    logAudit: (...args: Parameters<typeof real.logAudit>) => {
      if ((args[3] as { box?: string } | undefined)?.box === failing.box) {
        return Promise.reject(new Error("the audit log is down"));
      }
      return real.logAudit(...args);
    },
  };
});

const FROM = { ip: null, userAgent: null };
const OLD = "+16505550142";
const NEW = "+16505550177";

describe.runIf(url)("the sign-up page's consents and their audit entries", () => {
  let client: PrismaClient;
  const created: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    if (created.length > 0) {
      await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
      await client.analyticsEvent.deleteMany({ where: { userId: { in: created } } });
      await client.user.deleteMany({ where: { id: { in: created } } });
    }
    await client.$disconnect();
  });

  it.each(["contact", "texts"])(
    "keeps what was there when the entry for the %s box can't be written",
    async (box) => {
      const { id } = await client.user.create({
        data: { email: `join-audit-${crypto.randomUUID()}@example.com` },
      });
      created.push(id);
      await recordJoinConsents(id, OLD, FROM, { client });
      const entries = () =>
        client.auditLog.count({ where: { actorId: id, event: "join_consent_given" } });
      expect(await entries()).toBe(2);

      failing.box = box;
      // Passed on in the save's own words, not the database's (consent-log.integration.test.ts).
      await expect(recordJoinConsents(id, NEW, FROM, { client })).rejects.toThrow(
        "Saving the sign-up consents failed",
      );
      failing.box = null;

      const rows = await client.joinConsent.findMany({ where: { userId: id } });
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.revokedAt === null)).toBe(true);
      expect(rows.find((r) => r.kind === "texts")?.phone).toBe(OLD);
      expect(await entries()).toBe(2);
    },
  );
});

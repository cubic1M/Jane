import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
// The REAL logAudit (its scrubbing, its metadata handling), writing to the test database: the
// default client of the app is not that database in CI, so its transaction is handed in.
const test = vi.hoisted(() => ({ system: undefined as unknown }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    logAudit: (
      actor: Parameters<typeof real.logAudit>[0],
      event: Parameters<typeof real.logAudit>[1],
      target: Parameters<typeof real.logAudit>[2],
      metadata?: Parameters<typeof real.logAudit>[3],
    ) =>
      real.logAudit(actor, event, target, metadata, {
        tx: test.system as never,
      }),
  };
});

import { systemDb } from "@/lib/system-db";
import { forgetRecordFacts } from "./forget";
import { writeRecordFact } from "./store";

// What is REALLY written to audit_log when a fact is saved: the row, read back from the table, holds
// the key and the area and neither the merchant nor the value.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the audit rows of the record's store", () => {
  let client: PrismaClient;
  let userId = "";

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    test.system = systemDb("test: the audit rows the record writes", client);
    userId = (
      await client.user.create({
        data: { email: `record-audit-${crypto.randomUUID()}@example.com` },
      })
    ).id;
  });
  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { actorId: userId } });
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
  });

  it("holds the key and area of a save, and nothing of the subject or the value", async () => {
    const value = "zzdistinctive.person@example.com";
    const result = await writeRecordFact(
      userId,
      {
        key: "merchant.account_email",
        subject: { kind: "merchant", key: "zzdistinctivemerchant" },
        value,
        origin: "told",
        sourceRef: "fill:cancel-subscription-email:account_email",
      },
      { client },
    );
    expect(result).toEqual({ ok: true, outcome: "created" });

    const rows = await client.$queryRaw<{ event: string; metadata: unknown; text: string }[]>`
      SELECT event, metadata, row_to_json(audit_log)::text AS text
      FROM audit_log WHERE actor_id = ${userId}`;
    expect(rows).toHaveLength(1);
    expect(rows[0].event).toBe("record_fact_saved");
    expect(rows[0].metadata).toEqual({ key: "merchant.account_email", area: "merchant" });
    // The whole row, every column, as the database holds it.
    for (const secret of ["zzdistinctive", "streamflix", "cancel-subscription-email"]) {
      expect(rows[0].text).not.toContain(secret);
    }
  });

  it("holds the key and area of a forget, and nothing of the subject or the value", async () => {
    const user = await client.user.create({
      data: { email: `record-audit-${crypto.randomUUID()}@example.com` },
    });
    try {
      await writeRecordFact(
        user.id,
        {
          key: "merchant.support_email",
          subject: { kind: "merchant", key: "zzdistinctivemerchant" },
          value: "zzdistinctive.help@example.com",
          origin: "told",
        },
        { client },
      );
      await forgetRecordFacts(user.id, { subject: "all" }, { client });
      const rows = await client.$queryRaw<{ event: string; metadata: unknown; text: string }[]>`
        SELECT event, metadata, row_to_json(audit_log)::text AS text
        FROM audit_log WHERE actor_id = ${user.id} ORDER BY created_at, id`;
      expect(rows.map((r) => r.event)).toEqual(["record_fact_saved", "record_fact_forgotten"]);
      for (const row of rows) {
        expect(row.metadata).toEqual({ key: "merchant.support_email", area: "merchant" });
        expect(row.text).not.toContain("zzdistinctive");
      }
    } finally {
      await client.auditLog.deleteMany({ where: { actorId: user.id } });
      await client.user.delete({ where: { id: user.id } });
    }
  });
});

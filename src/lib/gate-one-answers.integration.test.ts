import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// The real logAudit, wrapped so one call can be made to fail and the entry seen to roll back.
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return { ...real, logAudit: vi.fn(real.logAudit) };
});

import { logAudit } from "@/lib/audit";
import { saveOwnAiEntry } from "./gate-one-answers";

// Gate 1's #6 entries (spec step 299) against a real, migrated database: two numbers and a day, no
// names, each saved with its audit row in one transaction. The days asked are in 2026, after every
// window gate-one.integration.test.ts counts.
const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("a founder's #6 entry, against a real database", () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID().slice(0, 8);
  const admin = { id: `gate1-admin-${suffix}`, email: null };
  // An admin whose save fails after its audit row is written: nothing of theirs may stay.
  const failed = { id: `gate1-admin-${suffix}-failed`, email: null };
  const saved: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    try {
      await client.auditLog.deleteMany({ where: { actorId: { in: [admin.id, failed.id] } } });
      if (saved.length > 0) {
        await client.gateOneAiAnswer.deleteMany({ where: { id: { in: saved } } });
      }
    } finally {
      await client.$disconnect();
    }
  });

  it("keeps the two numbers and the day, with an audit row naming the admin", async () => {
    const now = new Date("2026-12-18T15:00:00Z");
    const id = await saveOwnAiEntry(
      admin,
      { asked: 12, saidYes: 4, askedOn: "2026-12-01" },
      { client, now },
    );
    saved.push(id);
    const row = await client.gateOneAiAnswer.findUniqueOrThrow({ where: { id } });
    expect(row).toEqual({
      id,
      asked: 12,
      saidYes: 4,
      askedOn: new Date("2026-12-01T00:00:00Z"),
      enteredAt: now,
    });
    expect(
      await client.auditLog.findMany({
        where: { actorId: admin.id, event: "gate_one_ai_answers_saved" },
        select: { actorType: true, targetType: true, targetId: true, metadata: true },
      }),
    ).toEqual([
      {
        actorType: "admin",
        targetType: "gate_one_ai_answer",
        targetId: id,
        metadata: { asked: 12, said_yes: 4, asked_on: "2026-12-01" },
      },
    ]);
  });

  it("keeps no entry when its audit row can't be written", async () => {
    const now = new Date("2026-12-18T15:00:01.234Z");
    vi.mocked(logAudit).mockRejectedValueOnce(new Error("audit log unavailable"));
    await expect(
      saveOwnAiEntry(admin, { asked: 5, saidYes: 1, askedOn: "2026-12-02" }, { client, now }),
    ).rejects.toThrow("audit log unavailable");
    expect(await client.gateOneAiAnswer.count({ where: { enteredAt: now } })).toBe(0);
  });

  it("keeps neither the entry nor its audit row when the save fails after the audit row", async () => {
    // The real audit write runs, then the save fails. Both must be gone, which holds only when the
    // audit row is written inside the entry's transaction (logAudit's { tx }), not beside it.
    const real = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit");
    const now = new Date("2026-12-18T15:00:02.345Z");
    vi.mocked(logAudit).mockImplementationOnce(async (...args) => {
      await real.logAudit(...args);
      throw new Error("failed after the audit row");
    });
    await expect(
      saveOwnAiEntry(failed, { asked: 6, saidYes: 2, askedOn: "2026-12-03" }, { client, now }),
    ).rejects.toThrow("failed after the audit row");
    expect(await client.gateOneAiAnswer.count({ where: { enteredAt: now } })).toBe(0);
    expect(await client.auditLog.count({ where: { actorId: failed.id } })).toBe(0);
  });

  it("stores the earliest day the check takes, 0001-01-01", async () => {
    // checkOwnAiEntry refuses year 0, which Postgres can't store; the first day it takes is kept.
    const now = new Date("2026-12-18T15:00:03.456Z");
    const id = await saveOwnAiEntry(
      admin,
      { asked: 1, saidYes: 0, askedOn: "0001-01-01" },
      { client, now },
    );
    saved.push(id);
    const row = await client.gateOneAiAnswer.findUniqueOrThrow({ where: { id } });
    expect(row.askedOn.toISOString()).toBe("0001-01-01T00:00:00.000Z");
  });

  it("is a table of numbers and days only, no person's row and no names", async () => {
    const columns = await client.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'gate_one_ai_answers' ORDER BY ordinal_position`;
    expect(columns.map((c) => c.column_name)).toEqual([
      "id",
      "asked",
      "said_yes",
      "asked_on",
      "entered_at",
    ]);
    // A system record (docs/security/rls.md): a person's role may use none of it.
    const [plan] = await client.$queryRaw<{ kind: string; privileges: string[] }[]>`
      SELECT kind, privileges FROM jane_rls_plan() WHERE table_name = 'gate_one_ai_answers'`;
    expect(plan).toEqual({ kind: "none", privileges: [] });
  });

  // When the suite runs without a bypass, TEST_DATABASE_URL is the jane_app login
  // (src/test-setup/no-bypass-global.ts), which may use no table itself.
  it.runIf(process.env.TEST_NO_BYPASS === "1")(
    "can't be read on the app's login itself",
    async () => {
      const app = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
      await app.connect();
      try {
        await expect(app.query("SELECT count(*) FROM gate_one_ai_answers")).rejects.toThrow(
          /permission denied/,
        );
      } finally {
        await app.end();
      }
    },
  );
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { scopedFor } from "@/lib/db-scoped";
import { asUserTransaction } from "@/lib/rls";
import { systemDb } from "@/lib/system-db";

// The case_decisions table by itself: one person's record of what was chosen on an action, numbered
// per action, that nothing can change and that goes only with the person. Held to what case_events
// is held to (case-events-table.integration.test.ts). Against a real, migrated Postgres
// (TEST_DATABASE_URL), logged in as the app is.

const url = process.env.TEST_DATABASE_URL;
const WHY = "Test: what the system's door may do to the decision record";

describe.runIf(url)("the decision record table", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  async function person() {
    const user = await client.user.create({
      data: { email: `case-decisions-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  }

  const entry = (userId: string, actionId: string, seq: number) => ({
    userId,
    actionId,
    seq,
    point: "timer",
    options: [{ code: "follow_up", open: true, blockedBy: null }],
    chosen: "follow_up",
    why: ["follow_ups_left"],
    decidedBy: "code",
    facts: { sentSoFar: 0 },
    eventSeq: seq,
  });

  async function recorded(userId: string, actionId = `action-${crypto.randomUUID()}`) {
    const row = await scopedFor(userId, client).caseDecisions.create({
      data: entry(userId, actionId, 1),
    });
    return { actionId, row };
  }

  const count = (userId: string) => client.caseDecision.count({ where: { userId } });

  it("is read and added to by its own person only", async () => {
    const [alice, bob] = [await person(), await person()];
    const { actionId } = await recorded(alice);

    expect(await scopedFor(alice, client).caseDecisions.count()).toBe(1);
    expect(await scopedFor(bob, client).caseDecisions.findMany({ where: { actionId } })).toEqual(
      [],
    );
    // Without a filter at all, as the person: the database itself shows nothing of the other's.
    expect(
      await asUserTransaction(client, bob, (tx) =>
        tx.caseDecision.findMany({ where: { actionId } }),
      ),
    ).toEqual([]);
    await expect(
      asUserTransaction(client, bob, (tx) =>
        tx.caseDecision.create({ data: entry(alice, actionId, 2) }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("numbers an action's rows once", async () => {
    const userId = await person();
    const { actionId } = await recorded(userId);
    const db = scopedFor(userId, client);

    await expect(
      db.caseDecisions.create({ data: entry(userId, actionId, 1) }),
    ).rejects.toMatchObject({ code: "P2002" });
    await db.caseDecisions.create({ data: entry(userId, actionId, 2) });
    expect(await count(userId)).toBe(2);
  });

  it("refuses every change, by the person, the system and the database's owner", async () => {
    const userId = await person();
    const { row } = await recorded(userId);
    const change = { where: { id: row.id }, data: { chosen: "team" } };

    await expect(
      asUserTransaction(client, userId, (tx) => tx.caseDecision.updateMany(change)),
    ).rejects.toThrow(/append-only/);
    await expect(systemDb(WHY, client).caseDecision.updateMany(change)).rejects.toThrow(
      /append-only/,
    );
    await expect(client.caseDecision.updateMany(change)).rejects.toThrow(/append-only/);
    await expect(
      client.$executeRaw`UPDATE case_decisions SET facts = '{}' WHERE id = ${row.id}`,
    ).rejects.toThrow(/append-only/);
    expect((await client.caseDecision.findUniqueOrThrow({ where: { id: row.id } })).chosen).toBe(
      "follow_up",
    );
  });

  it("refuses every removal while the person is there", async () => {
    const userId = await person();
    const { row } = await recorded(userId);
    const where = { where: { id: row.id } };

    await expect(
      asUserTransaction(client, userId, (tx) => tx.caseDecision.deleteMany(where)),
    ).rejects.toThrow(/append-only/);
    await expect(systemDb(WHY, client).caseDecision.deleteMany(where)).rejects.toThrow(
      /append-only/,
    );
    await expect(client.caseDecision.deleteMany(where)).rejects.toThrow(/append-only/);
    expect(await count(userId)).toBe(1);
  });

  it("goes with the person when their account is deleted, and is in their download first", async () => {
    const [userId, other] = [await person(), await person()];
    const { actionId } = await recorded(userId);
    await recorded(other);

    const file = await exportUserData(userId, { client });
    const rows = (file as unknown as { everythingElse: Record<string, Record<string, unknown>[]> })
      .everythingElse.caseDecisions;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actionId, seq: 1, chosen: "follow_up" });
    expect(rows[0]).not.toHaveProperty("userId");

    await deleteAllData(userId, { client });
    expect(await count(userId)).toBe(0);
    expect(await count(other)).toBe(1);
  });

  it("goes with a person removed by their removal's cascade", async () => {
    const userId = await person();
    await recorded(userId);
    await systemDb(WHY, client).user.deleteMany({ where: { id: userId } });
    expect(await count(userId)).toBe(0);
  });
});

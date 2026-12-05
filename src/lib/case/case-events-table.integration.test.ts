import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { scopedFor } from "@/lib/db-scoped";
import { asUserTransaction } from "@/lib/rls";
import { systemDb } from "@/lib/system-db";

// The case_events table by itself (the negotiation engine, part 1): one person's log, numbered per
// action, that nothing can change and that goes only with the person. Against a real, migrated
// Postgres (TEST_DATABASE_URL), logged in as the app is.

const url = process.env.TEST_DATABASE_URL;
const WHY = "Test: what the system's door may do to the log";

describe.runIf(url)("the action log table", { timeout: 60_000 }, () => {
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
      data: { email: `case-events-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  }

  const entry = (userId: string, actionId: string, seq: number, dedupeKey?: string) => ({
    userId,
    actionId,
    seq,
    type: "started",
    channel: "email",
    payload: { messageId: "m1" },
    dedupeKey: dedupeKey ?? `${actionId}:${seq}`,
  });

  async function logged(userId: string, actionId = `action-${crypto.randomUUID()}`) {
    const row = await scopedFor(userId, client).caseEvents.create({
      data: entry(userId, actionId, 1),
    });
    return { actionId, row };
  }

  const count = (userId: string) => client.caseEvent.count({ where: { userId } });

  it("is read and added to by its own person only", async () => {
    const [alice, bob] = [await person(), await person()];
    const { actionId } = await logged(alice);

    expect(await scopedFor(alice, client).caseEvents.count()).toBe(1);
    expect(await scopedFor(bob, client).caseEvents.findMany({ where: { actionId } })).toEqual([]);
    // Without a filter at all, as the person: the database itself shows nothing of the other's.
    expect(
      await asUserTransaction(client, bob, (tx) => tx.caseEvent.findMany({ where: { actionId } })),
    ).toEqual([]);
    await expect(
      asUserTransaction(client, bob, (tx) =>
        tx.caseEvent.create({ data: entry(alice, actionId, 2) }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("numbers an action's rows once, and takes a key once", async () => {
    const userId = await person();
    const { actionId, row } = await logged(userId);
    const db = scopedFor(userId, client);

    await expect(
      db.caseEvents.create({ data: entry(userId, actionId, 1, "another-key") }),
    ).rejects.toMatchObject({ code: "P2002" });
    await expect(
      db.caseEvents.create({ data: entry(userId, actionId, 2, row.dedupeKey) }),
    ).rejects.toMatchObject({ code: "P2002" });
    await db.caseEvents.create({ data: entry(userId, actionId, 2) });
    expect(await count(userId)).toBe(2);
  });

  it("refuses every change, by the person, the system and the database's owner", async () => {
    const userId = await person();
    const { row } = await logged(userId);
    const change = { where: { id: row.id }, data: { type: "finished" } };

    await expect(
      asUserTransaction(client, userId, (tx) => tx.caseEvent.updateMany(change)),
    ).rejects.toThrow(/append-only/);
    await expect(systemDb(WHY, client).caseEvent.updateMany(change)).rejects.toThrow(/append-only/);
    await expect(client.caseEvent.updateMany(change)).rejects.toThrow(/append-only/);
    await expect(
      client.$executeRaw`UPDATE case_events SET payload = '{}' WHERE id = ${row.id}`,
    ).rejects.toThrow(/append-only/);
    expect((await client.caseEvent.findUniqueOrThrow({ where: { id: row.id } })).type).toBe(
      "started",
    );
  });

  it("refuses every removal while the person is there", async () => {
    const userId = await person();
    const { row } = await logged(userId);
    const where = { where: { id: row.id } };

    await expect(
      asUserTransaction(client, userId, (tx) => tx.caseEvent.deleteMany(where)),
    ).rejects.toThrow(/append-only/);
    await expect(systemDb(WHY, client).caseEvent.deleteMany(where)).rejects.toThrow(/append-only/);
    await expect(client.caseEvent.deleteMany(where)).rejects.toThrow(/append-only/);
    expect(await count(userId)).toBe(1);
  });

  it("goes with the person when their account is deleted, and is in their download first", async () => {
    const [userId, other] = [await person(), await person()];
    const { actionId } = await logged(userId);
    await logged(other);

    const file = await exportUserData(userId, { client });
    const rows = (file as unknown as { everythingElse: Record<string, Record<string, unknown>[]> })
      .everythingElse.caseEvents;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actionId, seq: 1, type: "started" });
    expect(rows[0]).not.toHaveProperty("userId");

    await deleteAllData(userId, { client });
    expect(await count(userId)).toBe(0);
    expect(await count(other)).toBe(1);
  });

  it("keeps what was logged when the action itself is removed", async () => {
    const userId = await person();
    const finding = await client.finding.create({
      data: {
        userId,
        type: "bank_fees",
        key: `case-${crypto.randomUUID()}`,
        title: "Fees",
        confidence: "high",
        annualSavingsCents: 3500,
      },
    });
    const decision = await client.decision.create({
      data: { userId, findingId: finding.id, choice: "yes", cardSnapshot: {} },
    });
    const action = await client.action.create({
      data: { userId, decisionId: decision.id, type: "recover_bank_fees" },
    });
    await logged(userId, action.id);

    await scopedFor(userId, client).actions.deleteMany({ where: { id: action.id } });
    expect(await count(userId)).toBe(1);
  });

  it("goes with a person removed by their removal's cascade", async () => {
    const userId = await person();
    await logged(userId);
    await systemDb(WHY, client).user.deleteMany({ where: { id: userId } });
    expect(await count(userId)).toBe(0);
  });
});

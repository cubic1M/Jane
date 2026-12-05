import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { scopedFor } from "@/lib/db-scoped";
import { asUserTransaction } from "@/lib/rls";

// The case_steps table by itself (the negotiation engine, part 1): one person's ordered attempts
// on an action, which go with the action and with the person. Against a real, migrated Postgres
// (TEST_DATABASE_URL), logged in as the app is.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the action steps table", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  async function stepped() {
    const user = await client.user.create({
      data: { email: `case-steps-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    const finding = await client.finding.create({
      data: {
        userId: user.id,
        type: "bank_fees",
        key: `case-${crypto.randomUUID()}`,
        title: "Fees",
        confidence: "high",
        annualSavingsCents: 3500,
      },
    });
    const decision = await client.decision.create({
      data: { userId: user.id, findingId: finding.id, choice: "yes", cardSnapshot: {} },
    });
    const action = await client.action.create({
      data: { userId: user.id, decisionId: decision.id, type: "recover_bank_fees" },
    });
    const step = await scopedFor(user.id, client).caseSteps.create({
      data: { userId: user.id, actionId: action.id, position: 1, channel: "email" },
    });
    return { userId: user.id, actionId: action.id, step };
  }

  const count = (userId: string) => client.caseStep.count({ where: { userId } });

  it("starts planned, and changes as the attempt goes", async () => {
    const { userId, step } = await stepped();
    expect(step).toMatchObject({ status: "planned", result: null, deadlineAt: null });
    const deadlineAt = new Date("2027-01-02T10:00:00Z");
    await scopedFor(userId, client).caseSteps.updateMany({
      where: { id: step.id },
      data: { status: "waiting", deadlineAt },
    });
    expect(await client.caseStep.findUniqueOrThrow({ where: { id: step.id } })).toMatchObject({
      status: "waiting",
      deadlineAt,
    });
  });

  it("is its own person's only", async () => {
    const [alice, bob] = [await stepped(), await stepped()];
    expect(await scopedFor(bob.userId, client).caseSteps.count()).toBe(1);
    expect(
      await asUserTransaction(client, bob.userId, (tx) =>
        tx.caseStep.findMany({ where: { actionId: alice.actionId } }),
      ),
    ).toEqual([]);
    await expect(
      asUserTransaction(client, bob.userId, (tx) =>
        tx.caseStep.create({
          data: { userId: alice.userId, actionId: alice.actionId, position: 2, channel: "email" },
        }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("takes each place in an action's order once", async () => {
    const { userId, actionId } = await stepped();
    const db = scopedFor(userId, client);
    const next = { userId, actionId, channel: "email" };
    await expect(db.caseSteps.create({ data: { ...next, position: 1 } })).rejects.toMatchObject({
      code: "P2002",
    });
    await db.caseSteps.create({ data: { ...next, position: 2 } });
    expect(await count(userId)).toBe(2);
  });

  it("goes with its action, while what was logged in it stays", async () => {
    const { userId, actionId, step } = await stepped();
    const db = scopedFor(userId, client);
    await db.caseEvents.create({
      data: {
        userId,
        actionId,
        seq: 1,
        type: "started",
        dedupeKey: `${actionId}:1`,
        stepId: step.id,
      },
    });
    await db.actions.deleteMany({ where: { id: actionId } });
    expect(await count(userId)).toBe(0);
    expect((await db.caseEvents.findMany())[0]).toMatchObject({ stepId: step.id });
  });

  it("is in the person's download, and goes when their account is deleted", async () => {
    const { userId, actionId } = await stepped();
    const file = await exportUserData(userId, { client });
    const rows = (file as unknown as { everythingElse: Record<string, Record<string, unknown>[]> })
      .everythingElse.caseSteps;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actionId, position: 1, channel: "email" });
    expect(rows[0]).not.toHaveProperty("userId");

    await deleteAllData(userId, { client });
    expect(await count(userId)).toBe(0);
  });
});

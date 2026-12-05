import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));

import { personTransaction, type PersonTx } from "./db-scoped";
import { systemWithin, type SystemTx } from "./system-db";

// One of the system's writes inside a person's transaction (the outbox) gives the transaction back
// to the person however it ends, against a real, migrated Postgres logged in as the app is.

const url = process.env.TEST_DATABASE_URL;
const WHY = "Test: a system step inside a person's transaction";

describe.runIf(url)("a system step inside a person's transaction", { timeout: 60_000 }, () => {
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
      data: { email: `within-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    await client.budget.create({
      data: { userId: user.id, category: "FOOD_AND_DRINK", amountCents: 40_000 },
    });
    return user.id;
  }

  // Who the transaction is running as, and whose rows it can reach.
  async function seen(tx: PersonTx) {
    const [who] = await tx.$queryRaw<{ role: string }[]>`SELECT current_user::text AS role`;
    const budgets = await tx.budget.findMany({ select: { userId: true } });
    return { role: who!.role, owners: [...new Set(budgets.map((b) => b.userId))] };
  }

  const failures: [string, (system: SystemTx) => Promise<unknown>][] = [
    [
      "a plain throw, before the database is touched",
      async () => {
        throw new Error("before any query");
      },
    ],
    [
      "a query Prisma refuses to build",
      (system) => system.job.create({ data: { noSuchColumn: 1 } as never }),
    ],
  ];

  it.each(failures)("is the person's again after %s, caught by the caller", async (_, step) => {
    const [alice, bob] = [await person(), await person()];
    const after = await personTransaction(
      alice,
      async (tx) => {
        await expect(systemWithin(tx, alice, WHY, step)).rejects.toThrow();
        const state = await seen(tx);
        const others = await tx.budget.findMany({ where: { userId: bob } });
        return { ...state, others };
      },
      client,
    );
    expect(after).toEqual({ role: "jane_rls", owners: [alice], others: [] });
  });

  it("can't write another person's row after such a failure", async () => {
    const [alice, bob] = [await person(), await person()];
    await expect(
      personTransaction(
        alice,
        async (tx) => {
          await systemWithin(tx, alice, WHY, async () => {
            throw new Error("before any query");
          }).catch(() => {});
          await tx.budget.create({ data: { userId: bob, category: "GENERAL", amountCents: 1 } });
        },
        client,
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await client.budget.count({ where: { userId: bob } })).toBe(1);
  });

  it("passes on its own error when the database has already given the transaction up", async () => {
    const alice = await person();
    await expect(
      personTransaction(
        alice,
        (tx) =>
          systemWithin(tx, alice, WHY, (system) => system.$executeRaw`SELECT 1/0`).then(() => {}),
        client,
      ),
    ).rejects.toThrow(/division by zero/);
  });

  it("is the person's again after a step that worked", async () => {
    const [alice, bob] = [await person(), await person()];
    const state = await personTransaction(
      alice,
      async (tx) => {
        const across = await systemWithin(tx, alice, WHY, (system) =>
          system.budget.count({ where: { userId: { in: [alice, bob] } } }),
        );
        return { across, ...(await seen(tx)) };
      },
      client,
    );
    expect(state).toEqual({ across: 2, role: "jane_rls", owners: [alice] });
  });
});

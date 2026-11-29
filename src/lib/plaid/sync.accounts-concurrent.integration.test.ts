import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { personTransaction, scopedFor } from "@/lib/db-scoped";
import { lockAccountRows, lockLiveItem } from "./live-item";
import type { NormalizedAccount } from "@/data-sources/types";
import { saveAccounts } from "./sync";

// Two writes of one link's accounts at the same moment (the transactions sync and the investments sync
// of one link, two webhooks, a webhook and the nightly job) each updated the same account rows in a
// multi-row statement, and Postgres can lock those rows in a different order in each: "deadlock detected"
// (40P01) and one sync failed. The writes of one link's accounts now never interleave.
const url = process.env.TEST_DATABASE_URL;
const ACCOUNTS = 40;
const ROUNDS = 50;

describe.runIf(url)("two saves of one link's accounts at the same time", () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID();
  let userId: string;
  let itemId: string;
  const refs = Array.from(
    { length: ACCOUNTS },
    (_, i) => `${suffix}-a${String(i).padStart(2, "0")}`,
  );
  const list = (round: number, reversed: boolean): NormalizedAccount[] => {
    const all = refs.map((ref, i) => ({
      ref,
      name: `Account ${i} round ${round}`,
      kind: "checking" as const,
      mask: String(1000 + i),
      currentBalanceCents: round * 100 + i,
    }));
    return reversed ? all.reverse() : all;
  };

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    userId = (await client.user.create({ data: { email: `deadlock-${suffix}@example.com` } })).id;
    itemId = (
      await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `${suffix}-item`,
          accessTokenEncrypted: "x",
          institutionName: "Bank",
        },
      })
    ).id;
  });
  beforeEach(async () => {
    await client.account.deleteMany({ where: { userId } });
    await client.account.createMany({
      data: refs.slice(0, 2).map((ref) => ({
        userId,
        source: "plaid" as const,
        itemId,
        plaidAccountId: ref,
        name: "start",
        type: "depository",
      })),
    });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
  });

  // The shape of the fault, forced: two transactions that reach the same two rows in opposite orders (what
  // the multi-row UPDATE did in CI, where its plan reached the rows in a different order each time).
  const opposite = async (guard: boolean) => {
    const [r1, r2] = refs;
    const both = [r1!, r2!];
    const step = async (first: string, second: string, order: string[]) =>
      personTransaction(
        userId,
        async (tx) => {
          if (guard) await lockAccountRows(tx, userId, order);
          await tx.$executeRaw`UPDATE accounts SET name = 'x' WHERE user_id = ${userId} AND plaid_account_id = ${first}`;
          await new Promise((resolve) => setTimeout(resolve, 400));
          await tx.$executeRaw`UPDATE accounts SET name = 'x' WHERE user_id = ${userId} AND plaid_account_id = ${second}`;
        },
        client,
      );
    return Promise.allSettled([step(r1!, r2!, both), step(r2!, r1!, [...both].reverse())]);
  };

  it("control: two transactions taking two rows in opposite orders deadlock (40P01)", async () => {
    const results = await opposite(false);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(
      String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason),
    ).toMatch(/deadlock|40P01|P2034/i);
  });

  it("taking the rows first in one fixed order, they wait for each other and both finish", async () => {
    const results = await opposite(true);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
  });

  it("two writes of one link take turns: the second waits for the first to commit", async () => {
    const log: string[] = [];
    const turn = (name: string, hold: number) =>
      personTransaction(
        userId,
        async (tx) => {
          await lockLiveItem(tx, itemId);
          log.push(`${name} in`);
          await new Promise((resolve) => setTimeout(resolve, hold));
          log.push(`${name} out`);
        },
        client,
      );
    await Promise.all([
      turn("a", 300),
      new Promise((r) => setTimeout(r, 50)).then(() => turn("b", 0)),
    ]);
    expect(log).toEqual(["a in", "a out", "b in", "b out"]);
  });

  it("neither fails, and the rows end with one of the two saves' figures", async () => {
    const db = scopedFor(userId, client);
    let failures = 0;
    for (let round = 1; round <= ROUNDS; round++) {
      const results = await Promise.allSettled([
        saveAccounts(db, itemId, { accounts: list(round, false) }, client),
        saveAccounts(db, itemId, { accounts: list(round, true) }, client),
      ]);
      for (const r of results)
        if (r.status === "rejected") {
          failures++;
        }
    }
    expect(failures).toBe(0);
    const rows = await client.account.findMany({ where: { userId } });
    expect(rows).toHaveLength(ACCOUNTS);
    expect(new Set(rows.map((r) => r.name.split(" round ")[1])).size).toBe(1);
  }, 120_000);
});

import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { plaidAccount, plaidTransaction, syncPage } from "@/data-sources/plaid/__fixtures__/plaid";
import { changeOver } from "@/insights/net-worth-series";
import { encrypt } from "@/lib/crypto";
import { netWorthHistoryWithNote } from "@/lib/hub/net-worth-history";
import { rebuildPastBalances } from "./past-balances";
import { replaceWithFullHistory } from "./replace";

// The one-tap move never costs the days of past balances Jane already had (debug walk of fec42d1,
// fault 5): a checking account whose short history adds up, and whose longer history does not add
// up at two 2025 month ends. Real Postgres, Plaid mocked.
const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-27T12:00:00Z");
const day = (d: string) => new Date(`${d}T00:00:00Z`);

// Amounts in cents, Plaid's sign (money out positive). Hand arithmetic, anchor $1,500.00 on Nov 20:
//   short link (Jun 2 on): four $50.00 charges, Jun 2, Jul 15, Sep 1, Nov 8
//     -> May 31 (the day before the first) is 150000 + 4 x 5000 = 170000, every month end well above -$1,000
//   longer read adds: Mar 10 $50.00; a $3,000.00 deposit Jan 20 (-300000); a $3,000.00 payment Nov 5 2025
//     -> Mar 9: 175000; Jan 19: 175000 - 300000 = -125000, so Dec 31 and Nov 30 2025 fail the rule;
//        Nov 4 2025: -125000 + 300000 = 175000, so Oct 31 2025 and earlier would pass again
const SHORT: [string, number][] = [
  ["2026-06-02", 5000],
  ["2026-07-15", 5000],
  ["2026-09-01", 5000],
  ["2026-11-08", 5000],
];
const OLDER: [string, number][] = [
  ["2026-03-10", 5000],
  ["2026-01-20", -300_000],
  ["2025-11-05", 300_000],
  ["2025-03-04", 5000],
];

describe.runIf(url)("the move keeps the past balances Jane already had", () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID();
  let userId: string;
  let oldItem: string;
  let accountId: string;
  const acc = `${suffix}-old-acc`;
  const newAcc = `${suffix}-new-acc`;
  const api = {
    itemPublicTokenExchange: vi.fn(),
    itemRemove: vi.fn().mockResolvedValue({ data: {} }),
    itemGet: vi.fn().mockResolvedValue({ data: { item: { institution_id: "ins_1" } } }),
    accountsGet: vi.fn(),
    transactionsSync: vi.fn(),
    transactionsRecurringGet: vi.fn(),
  } as unknown as PlaidApi;
  const mocks = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

  const derived = async () =>
    (
      await client.balanceSnapshot.findMany({
        where: { accountId, source: "derived" },
        orderBy: { date: "asc" },
        select: { date: true, balanceCents: true },
      })
    ).map((r) => [r.date.toISOString().slice(0, 10), r.balanceCents] as const);
  const chart = () => netWorthHistoryWithNote(userId, 150_000, { client, now: NOW });

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    userId = (await client.user.create({ data: { email: `keep-${suffix}@example.com` } })).id;
    const item = await client.plaidItem.create({
      data: {
        userId,
        plaidItemId: `${suffix}-old-item`,
        accessTokenEncrypted: encrypt("access-sandbox-old-link"),
        institutionName: "Slow Platypus Bank",
        transactionsCursor: "old-cursor",
        createdAt: new Date("2026-10-01T12:00:00Z"),
      },
    });
    oldItem = item.id;
    accountId = (
      await client.account.create({
        data: {
          userId,
          source: "plaid",
          itemId: oldItem,
          plaidAccountId: acc,
          name: "Plaid Checking",
          mask: "0000",
          type: "depository",
          subtype: "checking",
          currentBalanceCents: 150_000,
        },
      })
    ).id;
    await client.balanceSnapshot.create({
      data: { userId, accountId, date: day("2026-11-20"), balanceCents: 150_000 },
    });
    await client.transaction.createMany({
      data: SHORT.map(([date, amountCents], i) => ({
        userId,
        accountId,
        source: "plaid" as const,
        plaidTransactionId: `${suffix}-old-${i}`,
        date: day(date),
        amountCents,
        description: `SHOP ${date}`,
      })),
    });
    await client.auditLog.create({
      data: {
        actorType: "system",
        event: "plaid_history_checked",
        targetType: "plaid_item",
        targetId: oldItem,
        metadata: {
          status: "HISTORICAL_UPDATE_COMPLETE",
          daysRequested: 365,
          earliest: "2026-06-02",
          latest: "2026-11-08",
          count: 4,
          cursorMovedAt: null,
          rescannedAt: "2026-11-20T00:00:00.000Z",
        },
      },
    });
    mocks.itemPublicTokenExchange.mockResolvedValue({
      data: { access_token: "access-sandbox-new-link", item_id: `${suffix}-new-item` },
    });
    mocks.accountsGet.mockResolvedValue({
      data: { accounts: [plaidAccount({ account_id: newAcc })] },
    });
    mocks.transactionsSync.mockResolvedValue(
      syncPage({
        accounts: [plaidAccount({ account_id: newAcc })],
        added: [...SHORT, ...OLDER].map(([date, cents], i) => ({
          ...plaidTransaction({
            transaction_id: `${suffix}-new-${i}`,
            date,
            amount: cents / 100,
            name: `SHOP ${date}`,
            merchant_name: null,
            personal_finance_category: undefined,
          }),
          account_id: newAcc,
        })),
        next_cursor: "new-cursor",
        status: "HISTORICAL_UPDATE_COMPLETE",
      }),
    );
  });

  afterAll(async () => {
    // Only this suite's links (the test database is shared).
    const ids = (await client.plaidItem.findMany({ where: { userId }, select: { id: true } })).map(
      (i) => i.id,
    );
    await client.auditLog.deleteMany({
      where: { event: { startsWith: "plaid_history" }, targetId: { in: [...ids, oldItem] } },
    });
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  // The move happens once, however the tests are selected or ordered.
  let state: Promise<{
    before: Awaited<ReturnType<typeof derived>>;
    beforeChart: Awaited<ReturnType<typeof chart>>;
    result: Awaited<ReturnType<typeof replaceWithFullHistory>>;
    after: Awaited<ReturnType<typeof derived>>;
    afterChart: Awaited<ReturnType<typeof chart>>;
  }> | null = null;
  const moved = () =>
    (state ??= (async () => {
      await rebuildPastBalances(userId, { client, now: NOW });
      const before = await derived();
      const beforeChart = await chart();
      const result = await replaceWithFullHistory(
        userId,
        oldItem,
        "public-sandbox-x",
        "Slow Platypus Bank",
        { client, api, sleep: async () => {} },
        NOW,
      );
      // What the sync after the move does.
      await rebuildPastBalances(userId, { client, now: NOW });
      return { before, beforeChart, result, after: await derived(), afterChart: await chart() };
    })());

  it("every day held before is still there, the days back to the later failing month end are added, the chart's change is the same", async () => {
    const { before, beforeChart, result, after, afterChart } = await moved();
    // Before the move: June 1 to Nov 19, 172 days; the line starts June 1.
    expect(before[0]).toEqual(["2026-06-01", 170_000]);
    expect(before.at(-1)).toEqual(["2026-11-19", 150_000]);
    expect(before).toHaveLength(172);
    expect(beforeChart.points[0].date).toBe("2026-06-01");
    expect(beforeChart.flatNote).toBeNull();
    expect(result).toMatchObject({ twins: 4, added: 4 });

    // 1. Nothing held before is gone or changed.
    const now = new Map(after);
    for (const [date, cents] of before) expect(now.get(date), date).toBe(cents);
    // 2. Days after the later failing month end (Dec 31, 2025) are added from the first plausible
    //    day: Jan 1 to Jan 19 still carry -125000 (the rule fails) and are left out; Jan 20 to May 31
    //    is 132 days.
    expect(after[0]).toEqual(["2026-01-20", 175_000]);
    expect(now.has("2026-01-19")).toBe(false);
    expect(now.get("2026-01-20")).toBe(175_000);
    expect(now.get("2026-05-31")).toBe(170_000);
    expect(after).toHaveLength(172 + 132);
    // 3. Nothing older was written (those days would be guesses): no 2025 row, no flat stretch.
    expect(after.some(([date]) => date < "2026-01-20")).toBe(false);
    expect(afterChart.points[0]).toEqual({ date: "2026-01-20", cents: 175_000 });
    expect(afterChart.flatNote).toBeNull();
    // 4. The range the chart showed before has the same figures and the same change, to the cent and
    //    the share.
    const sameRange = afterChart.points.filter((p) => p.date >= "2026-06-01");
    expect(sameRange).toEqual(beforeChart.points);
    expect(changeOver(sameRange)).toEqual(changeOver(beforeChart.points));
    expect(changeOver(beforeChart.points).share).toBeCloseTo(-20_000 / 170_000, 10);
  });

  it("says so under the chart when a held-back account is carried flat before its first kept day", async () => {
    await moved();
    // Another bank account with a real balance from 2025-06-01: the line now starts there, and the
    // checking account (whose own transactions reach back to March 2025) stands at its first known
    // value before January 1.
    const other = await client.account.create({
      data: {
        userId,
        source: "plaid",
        plaidAccountId: `${suffix}-savings`,
        name: "Savings",
        type: "depository",
        currentBalanceCents: 10_000,
      },
    });
    await client.balanceSnapshot.create({
      data: { userId, accountId: other.id, date: day("2025-06-01"), balanceCents: 10_000 },
    });
    const { points, flatNote } = await chart();
    expect(points[0].date).toBe("2025-06-01");
    expect(flatNote).toBe(
      "Before Jan 20, 2026, bank and card balances are shown at their first known value.",
    );
    await client.balanceSnapshot.deleteMany({ where: { accountId: other.id } });
    await client.account.delete({ where: { id: other.id } });
  });

  it("a card that was in credit at a month end keeps its days after it (it had none before)", async () => {
    const card = await client.account.create({
      data: {
        userId,
        source: "plaid",
        plaidAccountId: `${suffix}-card`,
        name: "Card",
        type: "credit",
        currentBalanceCents: 10_000,
      },
    });
    await client.balanceSnapshot.create({
      data: { userId, accountId: card.id, date: day("2026-11-20"), balanceCents: 10_000 },
    });
    // Owes $100.00 on Nov 20; bought $500.00 on Nov 5: on Nov 4 it was $400.00 in credit, so Oct 31 fails.
    await client.transaction.createMany({
      data: [
        ["BIG PURCHASE", "2026-11-05", 50_000],
        ["EARLIER", "2026-08-12", 7_000],
      ].map(([description, date, amountCents], n) => ({
        userId,
        accountId: card.id,
        source: "plaid" as const,
        plaidTransactionId: `${suffix}-card-${n}`,
        date: day(date as string),
        amountCents: amountCents as number,
        description: description as string,
      })),
    });
    await rebuildPastBalances(userId, { client, now: NOW });
    const rows = await client.balanceSnapshot.findMany({
      where: { accountId: card.id, source: "derived" },
      orderBy: { date: "asc" },
    });
    // Nov 1 to Nov 4 were in credit: left out. Kept: Nov 5 to Nov 19.
    expect(rows).toHaveLength(15);
    expect(rows[0].date.toISOString().slice(0, 10)).toBe("2026-11-05");
    expect(rows[0].balanceCents).toBe(10_000);
    expect(rows.every((r) => r.balanceCents >= 0)).toBe(true);
    expect(rows.at(-1)?.balanceCents).toBe(10_000);
    expect(rows.some((r) => r.date.toISOString().slice(0, 10) < "2026-11-05")).toBe(false);
  });
});

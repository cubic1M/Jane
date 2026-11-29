import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { stubTestKeys } from "@/lib/__fixtures__/env";
import { NO_PLAID as plaid } from "@/lib/__fixtures__/plaid";
import { linkDemoBank } from "@/lib/plaid/demo";
import { syncItem } from "@/lib/plaid/sync";
import { netWorthHistoryWithNote } from "./net-worth-history";

// The note under the net worth chart names an account kind as "shown at its first known value" only
// when, in the series the chart draws, that account has no balance of its own on the chart's first
// day. Against a real, migrated Postgres.
const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-28T15:00:00Z");
const day = (d: string) => new Date(`${d}T00:00:00Z`);

describe.runIf(url)("the chart's flat note says only what the chart draws", () => {
  let client: PrismaClient;
  const created: string[] = [];
  const person = async (label: string) => {
    const user = await client.user.create({
      data: { email: `flat-${label}-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };
  const account = (userId: string, name: string, type: string, createdAt: string) =>
    client.account.create({
      data: {
        userId,
        source: "plaid",
        plaidAccountId: `${name}-${crypto.randomUUID()}`,
        name,
        type,
        currentBalanceCents: 100_000,
        createdAt: new Date(`${createdAt}T10:00:00Z`),
      },
    });
  const snap = (userId: string, accountId: string, date: string) =>
    client.balanceSnapshot.create({
      data: { userId, accountId, date: day(date), balanceCents: 100_000 },
    });
  const note = async (userId: string) =>
    (await netWorthHistoryWithNote(userId, 100_000, { client, now: NOW })).flatNote;

  beforeAll(() => {
    stubTestKeys();
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("the demo person, seeded as the app seeds them: no bank or card is said to be flat", async () => {
    const userId = await person("demo");
    const { itemId } = await linkDemoBank(userId, { client, now: NOW });
    await syncItem(itemId, { client, api: plaid, now: NOW });
    const { points, flatNote } = await netWorthHistoryWithNote(userId, 100_000, {
      client,
      now: NOW,
    });
    expect(points.length).toBeGreaterThan(300);
    // The note follows the data: a kind is named only when one of its accounts has no balance of its
    // own on the chart's first day. The demo bank's checking and savings have a real year of daily
    // history, so no bank is named; a card whose transactions fail the demo history's own month-end
    // check (src/lib/plaid/demo-history.ts) has none and stands at today's balance, so it is.
    const accounts = await client.account.findMany({
      where: { userId },
      select: { id: true, type: true, name: true },
    });
    const first = async (id: string) =>
      (
        await client.balanceSnapshot.findFirst({
          where: { accountId: id },
          orderBy: { date: "asc" },
        })
      )?.date
        .toISOString()
        .slice(0, 10) ?? "9999";
    const flat = new Set<string>();
    for (const a of accounts) if ((await first(a.id)) > points[0].date) flat.add(a.type);
    expect(flat.has("depository")).toBe(false);
    expect(/bank balances/.test(flatNote ?? "")).toBe(false);
    expect(/card balances/.test(flatNote ?? "")).toBe(flat.has("credit"));
    // Linked today: the card has only today's balance, the investments and what is owned have no
    // history either (those two were named before this change); the bank is not named.
    expect(flatNote).toBe(
      "Before Nov 28, 2026, card balances and investments and things you own are shown at their first known value.",
    );
  });

  it("a bank linked the day before, with no older rows, while another account has two years: it is named, with its date", async () => {
    const userId = await person("late");
    const old = await account(userId, "Old checking", "depository", "2024-11-28");
    await snap(userId, old.id, "2024-11-28");
    await account(userId, "New checking", "depository", "2026-11-27");
    expect(await note(userId)).toBe(
      "Before Nov 27, 2026, bank balances are shown at their first known value.",
    );
  });

  it("only the kind that is really flat is named: a card with history from the first day is not", async () => {
    const userId = await person("kinds");
    const bank = await account(userId, "Checking", "depository", "2024-11-28");
    const card = await account(userId, "Card", "credit", "2024-11-28");
    await snap(userId, bank.id, "2024-11-28");
    await snap(userId, card.id, "2024-11-28");
    const late = await account(userId, "Savings", "depository", "2026-11-20");
    await snap(userId, late.id, "2026-11-20");
    expect(await note(userId)).toBe(
      "Before Nov 20, 2026, bank balances are shown at their first known value.",
    );
  });

  it("two kinds flat for different stretches (d2cg's shape): the sentence is true of both, dated by the earlier", async () => {
    const userId = await person("two-dates");
    const old = await account(userId, "Old savings", "depository", "2025-02-01");
    await snap(userId, old.id, "2025-02-01");
    const bank = await account(userId, "Checking", "depository", "2025-05-30");
    await snap(userId, bank.id, "2025-05-30");
    const card = await account(userId, "Card", "credit", "2025-03-04");
    await snap(userId, card.id, "2025-03-04");
    // Checking has its own balance from May 30 and the card from Mar 4: before Mar 4 both are carried at
    // their first known value (the card is not said to be flat after Mar 4, nor the bank after May 30).
    expect(await note(userId)).toBe(
      "Before Mar 4, 2025, bank balances and card balances are shown at their first known value.",
    );
  });

  it("every account starting on the chart's first day: no note", async () => {
    const userId = await person("same");
    const bank = await account(userId, "Checking", "depository", "2026-11-01");
    const card = await account(userId, "Card", "credit", "2026-11-01");
    await snap(userId, bank.id, "2026-11-01");
    await snap(userId, card.id, "2026-11-01");
    expect(await note(userId)).toBeNull();
  });

  it("the investment and loan wording is as before, with a bank that has history from the first day left out", async () => {
    const userId = await person("old-wording");
    const bank = await account(userId, "Checking", "depository", "2026-10-01");
    await snap(userId, bank.id, "2026-10-01");
    await account(userId, "Brokerage", "investment", "2026-11-20");
    await account(userId, "Mortgage", "loan", "2026-11-22");
    expect(await note(userId)).toBe(
      "Before Nov 20, 2026, investments and loans are shown at their first known value.",
    );
  });
});

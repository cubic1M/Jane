import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_DIFFER_TRIES_PER_DAY, REFUSAL_WAIT_DAYS } from "@/config/plaid";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { plaidAccount, plaidTransaction, syncPage } from "@/data-sources/plaid/__fixtures__/plaid";
import { encrypt } from "@/lib/crypto";
import { DAY_MS } from "@/lib/dates";
import { loadBankNotices } from "./bank-status";
import { historyForPerson, refusalsFor } from "./history";
import { REPLACE_WORDS, replaceWithFullHistory } from "./replace";

// After a refusal: what the person is told and when the tap comes back, for each reason (fault 4 of
// the debug walk of fec42d1: the answer said "pick the same accounts and try again", then the button
// vanished for 7 days). Real Postgres, Plaid mocked, the real clock (the refusal's row is dated by
// the database).
const url = process.env.TEST_DATABASE_URL;
const iso = (daysAgo: number, from = new Date()) =>
  new Date(from.getTime() - daysAgo * DAY_MS).toISOString().slice(0, 10);

describe("what each refusal says (the table in the pull request)", () => {
  it("has plain words for every reason, and the ones that wait say for how long", () => {
    expect(REPLACE_WORDS.not_offered).toBe(
      "Jane has nothing more to get from this bank right now.",
    );
    expect(REPLACE_WORDS.different_bank).toContain("different bank");
    expect(REPLACE_WORDS.accounts_differ).toContain("Pick the same accounts and try again.");
    expect(REPLACE_WORDS.accounts_differ).not.toMatch(/week|days/);
    expect(REPLACE_WORDS.not_ready).toContain("try again in an hour");
    expect(REPLACE_WORDS.busy).toContain("already started");
    expect(REPLACE_WORDS.read_differs).toContain("about a week");
    expect(REPLACE_WORDS.waiting_read).toContain("about a week");
    expect(REPLACE_WORDS.waiting_tries).toContain("Try again tomorrow");
    expect(REPLACE_WORDS.accounts_differ_last).toContain(
      "try again tomorrow with the same accounts",
    );
    expect(REPLACE_WORDS.accounts_differ_last).not.toContain("try again.");
    // Every reason that changes nothing says so.
    for (const [reason, words] of Object.entries(REPLACE_WORDS)) {
      if (reason !== "not_offered")
        expect(words, reason).toMatch(/[Nn]othing was changed|nothing was changed/);
    }
  });
});

describe.runIf(url)("refusals: the wait and the words, per reason", () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID();
  let userId: string;
  let oldItem: string;
  let oldAccount: string;
  const acc = `${suffix}-old-acc`;
  const newAcc = `${suffix}-new-acc`;
  const exchange = vi.fn();
  const api = {
    itemPublicTokenExchange: exchange,
    itemRemove: vi.fn().mockResolvedValue({ data: {} }),
    itemGet: vi.fn().mockResolvedValue({ data: { item: { institution_id: "ins_1" } } }),
    accountsGet: vi.fn(),
    transactionsSync: vi.fn(),
    transactionsRecurringGet: vi.fn(),
  } as unknown as PlaidApi;
  const mocks = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const sleep = async () => {};
  const held = [30, 20, 10];

  const read = (account: object, extra: object[] = []) => {
    mocks.accountsGet.mockResolvedValue({ data: { accounts: [account] } });
    mocks.transactionsSync.mockResolvedValue(
      syncPage({
        accounts: [account as never],
        added: held
          .map((d) => iso(d))
          .map((date, i) => ({
            ...plaidTransaction({
              transaction_id: `${suffix}-new-${i}-${date}`,
              date,
              amount: 20,
              name: `SHOP ${date}`,
              merchant_name: null,
              personal_finance_category: undefined,
            }),
            account_id: newAcc,
          }))
          .concat(extra as never[]),
        next_cursor: "new-cursor",
        status: "HISTORICAL_UPDATE_COMPLETE",
      }),
    );
  };
  const fine = () => plaidAccount({ account_id: newAcc });
  // The person shared other accounts: the mask is not the one Jane holds.
  const other = () => plaidAccount({ account_id: newAcc, mask: "9999" });
  const tap = (now = new Date()) =>
    replaceWithFullHistory(
      userId,
      oldItem,
      "public-sandbox-x",
      "Slow Platypus Bank",
      { client, api, sleep },
      now,
    );
  const offered = async (now = new Date()) => (await historyForPerson(userId, { client, now }))[0];
  const waiting = async (now = new Date()) =>
    (await loadBankNotices(userId, { client, now })).find((n) => n.kind === "full_history_waiting");

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    userId = (await client.user.create({ data: { email: `refuse-${suffix}@example.com` } })).id;
  });

  const forget = async () => {
    const ids = (await client.plaidItem.findMany({ where: { userId }, select: { id: true } })).map(
      (i) => i.id,
    );
    await client.auditLog.deleteMany({
      where: { event: { startsWith: "plaid_history" }, targetId: { in: ids } },
    });
  };

  afterAll(async () => {
    await forget();
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    exchange.mockReset().mockResolvedValue({
      data: { access_token: "access-sandbox-new-link", item_id: `${suffix}-new-item` },
    });
    mocks.itemRemove.mockReset().mockResolvedValue({ data: {} });
    read(fine());
    await forget();
    await client.plaidItem.deleteMany({ where: { userId } });
    oldItem = (
      await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `${suffix}-old-item-${Math.random()}`,
          accessTokenEncrypted: encrypt("access-sandbox-old-link"),
          institutionName: "Slow Platypus Bank",
          transactionsCursor: "old-cursor",
          // A fixed date before MAX_DAYS_REQUESTED_FROM: the link asked for a year, whatever day this runs.
          createdAt: new Date("2026-10-01T12:00:00Z"),
        },
      })
    ).id;
    oldAccount = (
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
          currentBalanceCents: 123456,
        },
      })
    ).id;
    await client.transaction.createMany({
      data: held.map((d, i) => ({
        userId,
        accountId: oldAccount,
        source: "plaid" as const,
        plaidTransactionId: `${suffix}-old-${i}-${Math.random()}`,
        date: new Date(`${iso(d)}T00:00:00Z`),
        amountCents: 2000,
        description: `SHOP ${iso(d)}`,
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
          earliest: iso(30),
          latest: iso(10),
          count: 3,
          cursorMovedAt: null,
          rescannedAt: new Date(Date.now() - 5 * DAY_MS).toISOString(),
        },
      },
    });
  });

  it("accounts_differ: no wait, the tap stays on offer, and the words say what is true", async () => {
    read(other());
    await expect(tap()).rejects.toMatchObject({ reason: "accounts_differ" });
    // The old link is untouched and the tap is still offered: no waiting notice, the offer notice stays.
    expect((await offered()).offer).toBe(true);
    expect((await offered()).waiting).toBeNull();
    expect(await waiting()).toBeUndefined();
    const notices = await loadBankNotices(userId, { client });
    expect(notices.some((n) => n.kind === "full_history")).toBe(true);
    expect(notices.some((n) => n.words.includes("did not line up"))).toBe(false);
    // Picking the same accounts works at once.
    read(fine());
    await expect(tap()).resolves.toMatchObject({ accounts: 1 });
  });

  it("accounts_differ: three tries a day for a link, then 'try again tomorrow', and the tap is back after a day", async () => {
    read(other());
    for (let i = 0; i < ACCOUNTS_DIFFER_TRIES_PER_DAY; i += 1) {
      expect((await offered()).offer, `try ${i}`).toBe(true);
      const last = i === ACCOUNTS_DIFFER_TRIES_PER_DAY - 1;
      // The first and second say "pick the same accounts and try again"; the third, which uses up the
      // day's allowance, says nothing changed and that it can be tried again tomorrow.
      const answer = await tap().catch((e: { reason: string }) => e.reason);
      expect(answer, `try ${i}`).toBe(last ? "accounts_differ_last" : "accounts_differ");
      expect(REPLACE_WORDS[answer as string]).toContain(last ? "try again tomorrow" : "try again.");
      expect(REPLACE_WORDS[answer as string]).toContain("nothing was changed");
    }
    expect(exchange).toHaveBeenCalledTimes(ACCOUNTS_DIFFER_TRIES_PER_DAY);
    // The fourth tap makes no new link at Plaid and says why.
    exchange.mockClear();
    await expect(tap()).rejects.toMatchObject({ reason: "waiting_tries" });
    expect(exchange).not.toHaveBeenCalled();
    const line = await offered();
    expect(line.offer).toBe(false);
    expect(line.waiting?.why).toBe("accounts_differ");
    const notice = await waiting();
    expect(notice?.words).toContain("pick the same accounts");
    expect(notice?.words).not.toContain("did not line up");
    expect(notice?.action).toBeNull();
    expect((await loadBankNotices(userId, { client })).some((n) => n.kind === "full_history")).toBe(
      false,
    );
    // A day and a minute later the tap is offered again, and a retap is not refused for waiting.
    const later = new Date(Date.now() + DAY_MS + 60_000);
    expect((await offered(later)).offer).toBe(true);
    read(fine());
    await expect(tap(later)).resolves.toMatchObject({ accounts: 1 });
  });

  it("read_differs: waits a week, the words say so, the server refuses a retap, the tap is back after the week", async () => {
    // A posted charge Jane holds, inside the days the new read returned, with no twin there.
    await client.transaction.create({
      data: {
        userId,
        accountId: oldAccount,
        source: "plaid",
        plaidTransactionId: `${suffix}-hole`,
        date: new Date(`${iso(15)}T00:00:00Z`),
        amountCents: 4242,
        description: "NO TWIN",
      },
    });
    await expect(tap()).rejects.toMatchObject({ reason: "read_differs" });
    const line = await offered();
    expect(line.offer).toBe(false);
    expect(line.waiting?.why).toBe("read_differs");
    const days = (line.waiting!.until.getTime() - Date.now()) / DAY_MS;
    expect(days).toBeGreaterThan(REFUSAL_WAIT_DAYS - 0.01);
    expect(days).toBeLessThanOrEqual(REFUSAL_WAIT_DAYS);
    const notice = await waiting();
    expect(notice?.words).toContain("did not line up");
    exchange.mockClear();
    await expect(tap()).rejects.toMatchObject({ reason: "waiting_read" });
    expect(exchange).not.toHaveBeenCalled();
    const later = new Date(Date.now() + (REFUSAL_WAIT_DAYS + 1) * DAY_MS);
    expect((await offered(later)).offer).toBe(true);
  });

  it("not_offered: a link nothing was asked of has no wait and no notice", async () => {
    await client.auditLog.deleteMany({
      where: { event: "plaid_history_checked", targetId: oldItem },
    });
    await expect(tap()).rejects.toMatchObject({ reason: "not_offered" });
    expect(await waiting()).toBeUndefined();
    expect((await refusalsFor([oldItem], { client })).size).toBe(0);
  });

  it("different_bank: no wait, nothing recorded as a refusal that holds the tap", async () => {
    await expect(
      replaceWithFullHistory(userId, oldItem, "public-sandbox-x", "Another Bank", {
        client,
        api,
        sleep,
      }),
    ).rejects.toMatchObject({ reason: "different_bank" });
    expect((await refusalsFor([oldItem], { client })).size).toBe(0);
    expect((await offered()).offer).toBe(true);
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { moneyFound, runDetection } from "@/detection/engine";
import { homeSummary } from "./home";

// Runs against a real, migrated Postgres (see src/detection/engine.integration.test.ts).
const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-10-15T12:00:00Z");

describe.runIf(url)("home summary against a real database", () => {
  let client: PrismaClient;
  let userId: string;
  let emptyId: string;

  beforeAll(async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const suffix = crypto.randomUUID();
    userId = (await client.user.create({ data: { email: `home-${suffix}@example.com` } })).id;
    emptyId = (await client.user.create({ data: { email: `empty-${suffix}@example.com` } })).id;
    const account = await client.account.create({
      data: { userId, source: "csv", name: "Checking", type: "depository", subtype: "checking" },
    });
    const day = (d: string) => new Date(`${d}T00:00:00Z`);
    await client.transaction.createMany({
      data: [
        ...["2026-07-15", "2026-08-15", "2026-09-15", "2026-10-15"].map((d) => ({
          userId,
          accountId: account.id,
          source: "csv" as const,
          dedupeKey: `n-${d}`,
          date: day(d),
          amountCents: 1549,
          description: "NETFLIX.COM",
          pfcPrimary: "ENTERTAINMENT",
          pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
          categorySource: "rule" as const,
        })),
        {
          userId,
          accountId: account.id,
          source: "csv" as const,
          dedupeKey: "fee",
          date: day("2026-09-01"),
          amountCents: 3400,
          description: "OVERDRAFT FEE",
          pfcPrimary: "BANK_FEES",
          pfcDetailed: "BANK_FEES_OVERDRAFT_FEES",
          categorySource: "rule" as const,
        },
      ],
    });
    await runDetection(userId, { client, now: NOW });
  });

  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: [userId, emptyId] } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("is null for someone without accounts", async () => {
    expect(await homeSummary(emptyId, { client, now: NOW })).toBeNull();
  });

  it("adds what investing loses each year to money found, once, and never the idle cash", async () => {
    const before = await homeSummary(userId, { client, now: NOW });
    const row = (topic: string, worthCents: number, worthKind = "saves") => ({
      userId,
      key: `investing:${topic}`,
      capability: "investing",
      topic,
      title: topic,
      worthCents,
      worthKind,
      confidencePercent: 80,
      confidenceReason: "test",
      urgency: "later",
      why: "test",
      actionLabel: "Open",
      actionHref: "/investments",
    });
    await client.suggestion.createMany({
      data: [
        row("investment_fees", 40_000),
        row("plan_menu", 25_000),
        row("employer_match", 100_000, "earns"),
        row("idle_cash", 999_000, "earns"),
        row("concentration", 5_000_000, "risk"),
      ],
    });
    const after = await homeSummary(userId, { client, now: NOW });
    // Fees count once (the larger of fees and the plan menu), the match counts, the idle cash
    // (the money page's own finding) and a risk do not.
    expect(after!.investingLeakCents).toBe(140_000);
    expect(after!.moneyFoundCents - before!.moneyFoundCents).toBe(140_000);
    await client.suggestion.deleteMany({ where: { userId } });
  });

  it("matches the report's numbers and lists the plan and what's coming up", async () => {
    const home = await homeSummary(userId, { client, now: NOW });

    expect(home?.moneyFoundCents).toBe(await moneyFound(userId, { client }));
    expect(home?.savedToDateCents).toBe(0);
    // Spec step 79: the plan card's count and total are /plan's.
    const open = await client.finding.findMany({
      where: { userId, status: { in: ["new", "shown"] } },
      select: { title: true, annualSavingsCents: true },
    });
    // The Saved tile's "Your plan" lists the biggest, by their titles.
    const biggest = [...open].sort(
      (a, b) => (b.annualSavingsCents ?? 0) - (a.annualSavingsCents ?? 0),
    );
    expect(home?.plan).toEqual({
      items: 2,
      annualSavingsCents: open.reduce((sum, f) => sum + (f.annualSavingsCents ?? 0), 0),
      onceCents: 0,
      top: biggest.map((f) => ({ title: f.title, cents: f.annualSavingsCents })),
    });
    // No goal yet: nothing to save toward.
    expect(home?.goal).toBeNull();
    expect(home?.newToDecide).toBe(2);
    // `kind` says what a row is, so a total of what's owed can leave a return window's purchase
    // out (src/lib/jane-agent/replies.ts comingUpReply; debug 3, 11-18).
    expect(home?.comingUp).toEqual([
      {
        key: "bill:Netflix:2026-11-15",
        date: "2026-11-15",
        label: "Netflix",
        amountCents: 1549,
        daysLeft: 31,
        href: "/bills",
        kind: "bill",
        bill: true,
      },
    ]);
    expect(home?.lastUpdated).toBeInstanceOf(Date);
  });

  it("counts only findings not seen yet as new, and lists the person's own deadlines", async () => {
    const [first] = await client.finding.findMany({ where: { userId }, orderBy: { id: "asc" } });
    await client.finding.update({ where: { id: first.id }, data: { status: "shown" } });
    const deadline = await client.deadline.create({
      data: { userId, title: "Use FSA money", dueOn: new Date("2026-10-30"), kind: "fsa" },
    });

    const home = await homeSummary(userId, { client, now: NOW });
    expect(home?.plan.items).toBe(2);
    expect(home?.newToDecide).toBe(1);
    expect(home?.comingUp[0]).toMatchObject({
      label: "Use FSA money",
      amountCents: null,
      daysLeft: 15,
      href: "/deadlines",
    });

    await client.finding.update({ where: { id: first.id }, data: { status: "new" } });
    await client.deadline.delete({ where: { id: deadline.id } });
  });

  it("counts unread alerts, leaving out read ones and types turned off", async () => {
    const base = { userId, title: "t", body: "b" };
    await client.alert.createMany({
      data: [
        { ...base, type: "fee_charged", key: "a" },
        { ...base, type: "fee_charged", key: "b", readAt: NOW },
        { ...base, type: "large_charge", key: "c" },
      ],
    });
    await client.user.update({
      where: { id: userId },
      data: { alertPrefs: { large_charge: "off" } },
    });

    expect((await homeSummary(userId, { client, now: NOW }))?.unreadAlerts).toBe(1);
  });

  it("works out safe to spend from the same budgets and goals the pages show", async () => {
    // Without a checking balance there's nothing to work it out from.
    expect((await homeSummary(userId, { client, now: NOW }))?.safeToSpend).toBeNull();
    await client.account.updateMany({ where: { userId }, data: { currentBalanceCents: 200_000 } });
    await client.budget.create({ data: { userId, category: "Entertainment", amountCents: 5_000 } });
    await client.savingsGoal.create({
      data: { userId, name: "Trip", targetCents: 120_000, targetDate: new Date("2027-10-15") },
    });
    const home = await homeSummary(userId, { client, now: NOW });
    // $50.00 for entertainment, less October's $15.49 Netflix.
    expect(home?.safeToSpend).toMatchObject({
      budgetsLeftCents: 5_000 - 1_549,
      goalsCents: 10_000,
    });
    const safe = home?.safeToSpend;
    expect(safe?.safeCents).toBe(
      (safe?.balanceCents ?? 0) -
        (safe?.billsCents ?? 0) -
        (safe?.budgetsLeftCents ?? 0) -
        (safe?.goalsCents ?? 0),
    );
  });

  it("hands a year with no IRS figures to Safe to spend as that year, and no year when there are figures (T32c)", async () => {
    // The checking balance and the budget above are in place. A day in 2026 has figures.
    const priced = await homeSummary(userId, { client, now: NOW });
    expect(priced?.safeToSpend).not.toBeNull();
    expect(priced?.safeToSpend?.taxNoParamsYear).toBeUndefined();
    // A day in 2028 has none. A person with pay that year has a tax to count, so the tax is not
    // counted and the line names that year (W-N). (With no income there is nothing to price.)
    const account = await client.account.findFirstOrThrow({ where: { userId } });
    await client.transaction.createMany({
      data: ["2028-07-15", "2028-07-31", "2028-08-15"].map((day) => ({
        userId,
        accountId: account.id,
        source: "csv" as const,
        dedupeKey: `t32c-pay-${day}`,
        date: new Date(`${day}T00:00:00Z`),
        amountCents: -400_000,
        description: "ACME PAYROLL",
        pfcPrimary: "INCOME",
        pfcDetailed: "INCOME_WAGES",
        categorySource: "rule" as const,
      })),
    });
    try {
      const later = new Date("2028-09-10T20:00:00Z");
      const unpriced = await homeSummary(userId, { client, now: later });
      expect(unpriced?.safeToSpend?.taxNoParamsYear).toBe(2028);
      expect(unpriced?.safeToSpend?.taxStatus).toBe("unknown");
    } finally {
      await client.transaction.deleteMany({
        where: { userId, dedupeKey: { startsWith: "t32c-pay-" } },
      });
    }
  });

  it("counts goals only up to what the year plan has room to save this month (books QA)", async () => {
    // A kept plan for October with $60.00 of room after dated payments and extra debt.
    const targets = {
      saving: 0,
      debt: 2_000,
      investing: 0,
      insurance: 1_000,
      taxes: 0,
      deadlines: 1_000,
    };
    const plan = await client.yearPlan.create({
      data: {
        userId,
        startMonth: "2026-10",
        months: [{ month: "2026-10", marginCents: 10_000, targets, actual: null, trimmed: true }],
      },
    });
    const home = await homeSummary(userId, { client, now: NOW });
    // The Trip goal wants $100.00 this month; the plan has room for $60.00.
    expect(home?.safeToSpend?.goalsCents).toBe(6_000);
    await client.yearPlan.delete({ where: { id: plan.id } });
    expect((await homeSummary(userId, { client, now: NOW }))?.safeToSpend?.goalsCents).toBe(10_000);
  });
});

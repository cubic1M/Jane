import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// Joining the Jane Cash waitlist (spec step 298) against a real, migrated database. The audit row and
// the analytics event are written through the app's default client, so it is pointed at the scratch
// database too (as src/app/chat/dock-tap.integration.test.ts does), and both are read back for real.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
});

import { joinJaneCashWaitlist, onJaneCashWaitlist } from "./waitlist";

const url = process.env.TEST_DATABASE_URL;
const EVENT = "jane_cash_waitlist_joined";

describe.runIf(url)("joining the Jane Cash waitlist, against a real database", () => {
  let client: PrismaClient;
  const created: string[] = [];

  const person = async () => {
    const user = await client.user.create({
      data: { email: `jane-cash-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };
  const auditsOf = (userId: string) =>
    client.auditLog.findMany({
      where: { actorId: userId, event: EVENT },
      select: { actorType: true, targetType: true, targetId: true, metadata: true },
    });
  const eventsOf = (userId: string) =>
    client.analyticsEvent.findMany({
      where: { userId, name: EVENT },
      select: { properties: true },
    });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    try {
      // With no ids (the setup failed) the filters would be dropped, and every row would go.
      if (created.length > 0) {
        // Audit rows have no tie to the user row: cleared by actor, as Delete all my data does.
        await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
        await client.user.deleteMany({ where: { id: { in: created } } });
      }
    } finally {
      await client.$disconnect();
    }
  });

  it("makes one row, one audit row and one event from five joins at once", async () => {
    const userId = await person();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => joinJaneCashWaitlist(userId, { from: "card", client })),
    );
    expect(results.filter((r) => r.added)).toHaveLength(1);
    expect(results.filter((r) => !r.added)).toHaveLength(4);
    expect(await client.janeCashWaitlistEntry.count({ where: { userId } })).toBe(1);
    // Where it came from, and no amount: exactly { from }.
    expect(await auditsOf(userId)).toEqual([
      { actorType: "user", targetType: null, targetId: null, metadata: { from: "card" } },
    ]);
    expect(await eventsOf(userId)).toEqual([{ properties: { from: "card" } }]);
  });

  it("holds who and when, and a second join changes nothing", async () => {
    const userId = await person();
    const now = new Date("2026-12-17T15:00:00.000Z");
    expect(await onJaneCashWaitlist(userId, { client })).toBe(false);

    expect(await joinJaneCashWaitlist(userId, { from: "plan", client, now })).toEqual({
      added: true,
    });
    const later = new Date("2026-12-18T09:30:00.000Z");
    expect(await joinJaneCashWaitlist(userId, { from: "report", client, now: later })).toEqual({
      added: false,
    });

    expect(await onJaneCashWaitlist(userId, { client })).toBe(true);
    expect(await client.janeCashWaitlistEntry.findMany({ where: { userId } })).toEqual([
      { userId, joinedAt: now },
    ]);
    // Only the join that made the row is logged.
    expect((await auditsOf(userId)).map((a) => a.metadata)).toEqual([{ from: "plan" }]);
    expect(await eventsOf(userId)).toEqual([{ properties: { from: "plan" } }]);
  });

  it("is each person's own: one person's join isn't another's", async () => {
    const joined = await person();
    const other = await person();
    await joinJaneCashWaitlist(joined, { from: "card", client });
    expect(await onJaneCashWaitlist(joined, { client })).toBe(true);
    expect(await onJaneCashWaitlist(other, { client })).toBe(false);
    expect(await client.janeCashWaitlistEntry.count({ where: { userId: other } })).toBe(0);
    // And the other person can still join, for themselves.
    expect(await joinJaneCashWaitlist(other, { from: "card", client })).toEqual({ added: true });
  });

  // The join is its own small write: the card it was tapped on stays where it was, unanswered.
  it("leaves the idle-cash finding shown, with no decision, action or suggestion answer", async () => {
    const userId = await person();
    const finding = await client.finding.create({
      data: {
        userId,
        type: "idle_cash",
        key: "depository",
        title: "$8,400.00 more cash than 3 months of spending",
        annualSavingsCents: 33_600,
        amountCents: 840_000,
        confidence: "high",
        status: "shown",
        evidence: { totalBalanceCents: 2_400_000, excessCents: 840_000 },
      },
    });

    await joinJaneCashWaitlist(userId, { from: "card", client });

    const after = await client.finding.findUniqueOrThrow({ where: { id: finding.id } });
    expect(after.status).toBe("shown");
    expect(after.updatedAt).toEqual(finding.updatedAt);
    expect(await client.decision.count({ where: { userId } })).toBe(0);
    expect(await client.action.count({ where: { userId } })).toBe(0);
    expect(await client.suggestionOutcome.count({ where: { userId } })).toBe(0);
    // Nothing the join wrote carries the finding's figures.
    const written = JSON.stringify([await auditsOf(userId), await eventsOf(userId)]);
    expect(written).not.toMatch(/840000|33600|8,400|cents|amount|rate|balance/i);
  });
});

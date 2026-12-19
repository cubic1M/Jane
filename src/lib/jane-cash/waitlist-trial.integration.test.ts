import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// Trial people (spec step 138) are sample data, never in analytics: one who joins the Jane Cash
// waitlist (spec step 298) is on the list until they're deleted, but no analytics row is written for
// them. The real track() runs here, through the app's default client pointed at the scratch database.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
});

import { joinJaneCashWaitlist } from "./waitlist";

const url = process.env.TEST_DATABASE_URL;
const EVENT = "jane_cash_waitlist_joined";

describe.runIf(url)("a trial person joining the Jane Cash waitlist", () => {
  let client: PrismaClient;
  const created: string[] = [];

  const person = async (id?: string) => {
    const user = await client.user.create({
      data: { ...(id ? { id } : {}), email: `jane-cash-trial-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    try {
      if (created.length > 0) {
        await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
        await client.user.deleteMany({ where: { id: { in: created } } });
      }
    } finally {
      await client.$disconnect();
    }
  });

  it("is on the list, and gets no analytics row", async () => {
    const userId = await person(`trial_${crypto.randomUUID().replace(/-/g, "")}`);
    // From a card: /report's box is never shown to a trial person.
    expect(await joinJaneCashWaitlist(userId, { from: "card", client })).toEqual({ added: true });
    expect(await client.janeCashWaitlistEntry.count({ where: { userId } })).toBe(1);
    expect(await client.analyticsEvent.count({ where: { userId } })).toBe(0);
  });

  it("while a real person who joins gets one", async () => {
    const userId = await person();
    expect(await joinJaneCashWaitlist(userId, { from: "report", client })).toEqual({ added: true });
    expect(
      await client.analyticsEvent.findMany({
        where: { userId },
        select: { name: true, properties: true },
      }),
    ).toEqual([{ name: EVENT, properties: { from: "report" } }]);
  });
});

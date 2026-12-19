import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// POST /api/jane-cash/waitlist (spec step 298) against a real, migrated database: the route, its
// writer, its own limit, the audit row and the analytics event all go through the app's default
// client, pointed at the scratch database here. Only the signed-in person is stood in for, and the
// email sender is watched: a join sends nothing.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
});
const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/session", async () => {
  const { TERMS_VERSION } = await import("@/config/legal");
  return {
    getCurrentUser: async () => ({
      id: who.id,
      email: "a@example.com",
      role: "user",
      termsVersion: TERMS_VERSION,
    }),
  };
});

const mail = vi.hoisted(() => ({ sendEmail: vi.fn(), sendMagicLink: vi.fn() }));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  ...mail,
}));

import { RATE_LIMITS } from "@/config/rate-limits";
import { POST } from "./route";

const url = process.env.TEST_DATABASE_URL;
const EVENT = "jane_cash_waitlist_joined";

const tap = (from: unknown) =>
  POST(
    new Request("http://localhost/api/jane-cash/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from }),
    }),
  );

describe.runIf(url)("POST /api/jane-cash/waitlist, against a real database", () => {
  let client: PrismaClient;
  const created: string[] = [];

  const person = async () => {
    const user = await client.user.create({
      data: { email: `jane-cash-route-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    who.id = user.id;
    return user.id;
  };
  const rowsOf = (userId: string) => client.janeCashWaitlistEntry.findMany({ where: { userId } });
  const auditsOf = (userId: string) =>
    client.auditLog.findMany({
      where: { actorId: userId, event: EVENT },
      select: { metadata: true },
    });
  const eventsOf = (userId: string) =>
    client.analyticsEvent.findMany({
      where: { userId, name: EVENT },
      select: { properties: true },
    });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    mail.sendEmail.mockClear();
    mail.sendMagicLink.mockClear();
  });
  afterAll(async () => {
    try {
      // With no ids (the setup failed) the filters would be dropped, and every row would go.
      if (created.length > 0) {
        await client.auditLog.deleteMany({ where: { actorId: { in: created } } });
        await client.rateLimit.deleteMany({
          where: { key: { in: created.map((id) => `janeCashWaitlist:${id}`) } },
        });
        await client.user.deleteMany({ where: { id: { in: created } } });
      }
    } finally {
      await client.$disconnect();
    }
  });

  it("makes one row of two taps at once, and logs only the tap that made it", async () => {
    const userId = await person();
    const answers = await Promise.all([tap("report"), tap("card")]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    const bodies = (await Promise.all(answers.map((a) => a.json()))) as {
      ok: boolean;
      added: boolean;
    }[];
    expect(bodies.map((b) => b.ok)).toEqual([true, true]);
    expect(bodies.filter((b) => b.added)).toHaveLength(1);
    const from = bodies[0].added ? "report" : "card";

    // Who and when, and nothing else.
    const rows = await rowsOf(userId);
    expect(rows).toEqual([{ userId, joinedAt: expect.any(Date) }]);
    // Where it came from, and no amount: exactly { from }.
    expect(await auditsOf(userId)).toEqual([{ metadata: { from } }]);
    expect(await eventsOf(userId)).toEqual([{ properties: { from } }]);

    // A tap later changes nothing.
    const again = await tap("plan");
    expect(await again.json()).toEqual({ ok: true, added: false });
    expect(await rowsOf(userId)).toEqual(rows);
    expect(await auditsOf(userId)).toHaveLength(1);

    // Nobody is emailed about it: not on the join, not on the taps after.
    expect(mail.sendEmail).not.toHaveBeenCalled();
    expect(mail.sendMagicLink).not.toHaveBeenCalled();
  });

  it("refuses the chat, Home or anywhere else with 400, and joins nobody", async () => {
    const userId = await person();
    for (const from of ["chat", "home", "email", "", null]) {
      expect((await tap(from)).status, String(from)).toBe(400);
    }
    expect(await rowsOf(userId)).toEqual([]);
    expect(await auditsOf(userId)).toEqual([]);
  });

  it("answers 429 past its own limit, and the list still has the person once", async () => {
    const userId = await person();
    const { limit, windowSeconds } = RATE_LIMITS.janeCashWaitlist;
    // The limit's windows start on fixed marks, and the route reads the clock on every tap: a mark
    // between two taps would start the count again. So every tap lands in the middle of this
    // window. Only the clock is stood in for; the timers and the database are real.
    const windowMs = windowSeconds * 1000;
    const midWindow = Math.floor(Date.now() / windowMs) * windowMs + windowMs / 2;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(midWindow);
      for (let i = 0; i < limit; i += 1) expect((await tap("report")).status).toBe(200);
      const over = await tap("report");
      expect(over.status).toBe(429);
    } finally {
      vi.useRealTimers();
    }
    expect(await rowsOf(userId)).toHaveLength(1);
    expect(await auditsOf(userId)).toHaveLength(1);
    expect(await eventsOf(userId)).toHaveLength(1);
    expect(mail.sendEmail).not.toHaveBeenCalled();
  });
});

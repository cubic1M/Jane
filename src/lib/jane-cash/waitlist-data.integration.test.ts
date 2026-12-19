import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import { deleteAllData } from "@/lib/account-deletion";
import { exportUserData } from "@/lib/data-export";
import { deleteTrialPerson } from "@/lib/trial-delete";
import { joinJaneCashWaitlist } from "./waitlist";

// The Jane Cash waitlist (spec step 298) is the person's data: Download my data has their row, named
// here because nothing else forces it (the download takes every table scopedFor lists, so leaving
// janeCashWaitlist out of scopedFor would drop it silently), and Delete all my data and trial
// deletion leave none. The row is written by the waitlist's own writer; its audit row and event are
// proven in waitlist.integration.test.ts.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the Jane Cash waitlist in Download my data and Delete all my data", () => {
  let client: PrismaClient;
  const created: string[] = [];

  const person = async (id?: string) => {
    const user = await client.user.create({
      data: { ...(id ? { id } : {}), email: `jane-cash-data-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  };
  const rowsOf = (userId: string) => client.janeCashWaitlistEntry.count({ where: { userId } });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    try {
      if (created.length > 0) await client.user.deleteMany({ where: { id: { in: created } } });
    } finally {
      await client.$disconnect();
    }
  });

  it("is in the download of its own person, as when they joined, and nobody else's", async () => {
    const mine = await person();
    const other = await person();
    const joinedAt = new Date("2026-12-17T15:00:00.000Z");
    await joinJaneCashWaitlist(mine, { from: "card", client, now: joinedAt });
    await joinJaneCashWaitlist(other, {
      from: "plan",
      client,
      now: new Date("2026-12-16T08:00:00.000Z"),
    });

    const file = await exportUserData(mine, { client });
    // Who is the person downloading it, so the row is when, and nothing else.
    expect(file.everythingElse.janeCashWaitlist).toEqual([{ joinedAt }]);
  });

  it("isn't in the download of someone who never joined", async () => {
    const userId = await person();
    const file = await exportUserData(userId, { client });
    expect(file.everythingElse.janeCashWaitlist).toBeUndefined();
  });

  it("goes with the person on Delete all my data", async () => {
    const userId = await person();
    await joinJaneCashWaitlist(userId, { from: "card", client });
    expect(await rowsOf(userId)).toBe(1);
    await deleteAllData(userId, { client });
    expect(await client.user.count({ where: { id: userId } })).toBe(0);
    expect(await rowsOf(userId)).toBe(0);
  });

  // The count, not deleteTrialPerson's answer: a sweep in another test on the same database may
  // delete a trial person first.
  it("goes with a sample trial person when they're deleted", async () => {
    const userId = await person(`trial_${crypto.randomUUID().replace(/-/g, "")}`);
    await joinJaneCashWaitlist(userId, { from: "report", client });
    expect(await rowsOf(userId)).toBe(1);
    await deleteTrialPerson(userId, "expired", { client });
    expect(await rowsOf(userId)).toBe(0);
  });

  it("goes with someone trying Jane with their own statement, whose Delete all my data is trial deletion", async () => {
    const userId = await person(`trial_own_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`);
    await joinJaneCashWaitlist(userId, { from: "card", client });
    expect(await rowsOf(userId)).toBe(1);
    await deleteAllData(userId, { client });
    expect(await client.user.count({ where: { id: userId } })).toBe(0);
    expect(await rowsOf(userId)).toBe(0);
  });
});

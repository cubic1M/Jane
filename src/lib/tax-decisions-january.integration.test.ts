import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { decideTax } from "@/lib/tax-decisions";
import { linkDemoBank } from "@/lib/plaid/demo";
import { syncItem } from "@/lib/plaid/sync";

// Walk fault 5 (Nov 28): on Jan 2 and Jan 15, 2027 "how much can I put in my 401k this year?" said
// "The 2026 limit ... $24,500 ... leaves $20,851 of room": the estimate is still for 2026 until the end
// of April, but "this year" is the person's calendar year, and 2026's room is closed. The answer says
// the year it is about.
const url = process.env.TEST_DATABASE_URL;
const MADE = new Date("2026-10-17T15:00:00Z");

describe.runIf(url)("the 401(k) limit answer, around New Year", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  let id = "";

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("PLAID_CLIENT_ID", "");
    vi.stubEnv("PLAID_SECRET", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = await client.user.create({
      data: { email: `taxdec-jan-${crypto.randomUUID()}@example.com` },
    });
    id = user.id;
    const { itemId } = await linkDemoBank(id, { client, now: MADE });
    await syncItem(itemId, { client, api: {} as PlaidApi, now: MADE });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id } });
    await client.$disconnect();
  });

  const ask = async (clock: string) =>
    (await decideTax(id, "k401_limit", { client, now: new Date(clock) })).text;

  it("on Dec 31 (3pm and 7pm Pacific) it is the 2026 limit with 2026's room", async () => {
    const threePm = await ask("2026-12-31T23:00:00Z");
    const sevenPm = await ask("2027-01-01T03:00:00Z");
    expect(threePm).toBe(sevenPm);
    expect(threePm).toContain("The 2026 limit for a 401(k) is $24,500.00");
    expect(threePm).toContain("of room");
  });

  it.each(["2027-01-02T18:00:00Z", "2027-01-15T18:00:00Z"])(
    "on %s it is the 2027 limit and does not call 2026's room this year's",
    async (clock) => {
      const text = await ask(clock);
      expect(text).toContain("The 2027 limit for a 401(k) is $25,500.00");
      expect(text).not.toContain("2026");
      expect(text).not.toContain("$24,500");
      expect(text).not.toContain("of room");
      expect(text).toContain("2027 paychecks");
    },
  );

  it("with no IRS figures for the calendar year yet it names the latest limit and does not call last year's pay this year's", async () => {
    const text = await ask("2028-01-15T18:00:00Z");
    expect(text).toContain("The 2027 limit for a 401(k) is $25,500.00");
    expect(text).toContain("doesn't have the IRS figures for 2028 yet");
    expect(text).not.toContain("of room");
  });

  it("from May the estimate and the calendar year are both 2027, as before", async () => {
    const text = await ask("2027-05-02T18:00:00Z");
    expect(text).toContain("The 2027 limit for a 401(k) is $25,500.00");
  });
});

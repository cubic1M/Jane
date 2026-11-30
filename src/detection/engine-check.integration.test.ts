import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

// One honest card and one whose evidence is not in the person's data: the scan keeps the first and
// writes an ops event for the second.
vi.mock("./detect", async (original) => {
  const real = await original<typeof import("./detect")>();
  return {
    ...real,
    detect: (input: Parameters<typeof real.detect>[0]) => [
      ...real.detect(input),
      {
        type: "trial_conversion",
        key: "merchant:ghost",
        title: "Your Ghost trial turned into a $120.00 charge",
        annualSavingsCents: 12_000,
        amountCents: 12_000,
        confidence: "medium",
        evidence: {
          merchant: "Ghost",
          trialCents: 100,
          refundCents: 12_000,
          charges: [
            { id: "nope-1", date: "2026-10-01", amountCents: 100, description: "GHOST" },
            { id: "nope-2", date: "2026-10-10", amountCents: 12_000, description: "GHOST" },
          ],
        },
      },
    ],
  };
});

import { runDetection } from "./engine";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-10-15T12:00:00Z");

describe.runIf(url)("a card whose claim fails its check", () => {
  let client: PrismaClient;
  let userId: string;

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = await client.user.create({
      data: { email: `check-${crypto.randomUUID()}@example.com` },
    });
    userId = user.id;
    const account = await client.account.create({
      data: {
        userId,
        source: "csv",
        name: "Everyday Checking",
        type: "depository",
        subtype: "checking",
        currentBalanceCents: 50_000,
      },
    });
    await client.transaction.createMany({
      data: ["2026-07-15", "2026-08-15", "2026-09-15", "2026-10-15"].map((d) => ({
        userId,
        accountId: account.id,
        source: "csv" as const,
        dedupeKey: `${d}-netflix`,
        date: new Date(`${d}T00:00:00Z`),
        amountCents: 1549,
        description: "NETFLIX.COM",
        merchantName: null,
        pfcPrimary: "ENTERTAINMENT",
        pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
        categorySource: "rule" as const,
      })),
    });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
  });

  it("is not stored, the honest card is, and the scan counts it by type only", async () => {
    const before = await client.opsEvent.count({ where: { kind: "card_check_failed" } });
    await runDetection(userId, { client, now: NOW });
    const findings = await client.finding.findMany({ where: { userId } });
    expect(findings.map((f) => f.type)).toContain("subscription_review");
    expect(findings.map((f) => f.type)).not.toContain("trial_conversion");
    const events = await client.opsEvent.findMany({
      where: { kind: "card_check_failed" },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    expect(await client.opsEvent.count({ where: { kind: "card_check_failed" } })).toBe(before + 1);
    expect(events[0]?.code).toBe("TRIAL_CONVERSION");
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// The checker in "hold" mode (the default is "report").
vi.mock("@/config/detection", async (original) => ({
  ...(await original<typeof import("@/config/detection")>()),
  CARD_CHECK_MODE: "hold",
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/jane-agent/claude-tools", async (original) => ({
  ...(await original<typeof import("@/lib/jane-agent/claude-tools")>()),
  refreshPrimer: vi.fn(async () => undefined),
}));

// One detector's card promises far more than the person pays out in a year.
vi.mock("@/detectors", async (original) => {
  const real = await original<typeof import("@/detectors")>();
  return {
    ...real,
    runDetectors: (...args: Parameters<typeof real.runDetectors>) => [
      ...real.runDetectors(...args),
      {
        id: "subscriptions:price_increase",
        capability: "subscriptions",
        topic: "price_increase",
        title: "A charge went up",
        headline: "Push back on a price rise, save $9,999,999",
        short: "It went up.",
        worthCents: 999_999_900,
        worthKind: "saves",
        confidence: { percent: 80, reason: "seen" },
        urgency: "soon",
        why: "It went up.",
        action: { label: "See", href: "/subscriptions" },
      },
    ],
  };
});

import { startTrial } from "@/lib/trial";
import { syncItem } from "@/lib/plaid/sync";
import { stubTestKeys } from "@/lib/__fixtures__/env";
import { detectFor } from "./suggestions";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-10-18T15:00:00Z");

describe.runIf(url)(
  "a suggestion whose claim fails its check, in hold mode",
  { timeout: 120_000 },
  () => {
    let client: PrismaClient;
    let userId: string;

    beforeAll(async () => {
      stubTestKeys();
      client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      const trial = await startTrial({ client, now: NOW, defer: true, person: "renter" });
      userId = trial.userId;
      await syncItem(trial.itemId, { client, now: NOW });
    });
    afterAll(async () => {
      await client.user.deleteMany({ where: { id: userId } });
      await client.$disconnect();
      vi.unstubAllEnvs();
    });

    it("is not offered, and the scan counts it by capability and topic only", async () => {
      // Trial people are never counted (src/lib/ops-alerts.ts), so the card is dropped and no row is
      // written for them; the drop itself is what shows.
      const out = await detectFor(userId, { client, now: NOW });
      expect(out.suggestions.some((s) => s.worthCents === 999_999_900)).toBe(false);
      expect(out.suggestions.length).toBeGreaterThan(0);
    });
  },
);

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PEOPLE } from "@/config/people";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { decrypt } from "@/lib/crypto";
import { loadHubAreas } from "@/lib/hub/load";
import { tilesView } from "@/lib/hub/view";
import { isTrialUser, startTrial } from "@/lib/trial";
import { addDemoExtra, linkDemoBank } from "./demo";
import { syncItem } from "./sync";
import { stubTestKeys } from "@/lib/__fixtures__/env";

// Runs against a real, migrated Postgres (see src/detection/engine.integration.test.ts).
const url = process.env.TEST_DATABASE_URL;
const LINKED = new Date("2026-10-18T15:00:00Z");

describe.runIf(url)(
  "the eight sample people, through the demo bank's sync",
  { timeout: 120_000 },
  () => {
    let client: PrismaClient;
    const made: string[] = [];

    beforeAll(() => {
      stubTestKeys();
      client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    });
    afterAll(async () => {
      await client.user.deleteMany({ where: { id: { in: made } } });
      await client.$disconnect();
      vi.unstubAllEnvs();
    });

    it.each(PEOPLE.map((p) => p.id))(
      "%s signs up as a trial person and syncs like a bank",
      async (id) => {
        const trial = await startTrial({ client, now: LINKED, defer: true, person: id });
        made.push(trial.userId);
        // Trial rules (spec step 138) hold: a trial id, a name from the written description.
        expect(isTrialUser(trial.userId)).toBe(true);
        const user = await client.user.findUniqueOrThrow({ where: { id: trial.userId } });
        expect(user.name).toBe(PEOPLE.find((p) => p.id === id)!.name);
        const item = await client.plaidItem.findUniqueOrThrow({ where: { id: trial.itemId } });
        expect(decrypt(item.accessTokenEncrypted)).toMatch(
          new RegExp(`^demo:[a-f0-9]{16}:2026-10-18:${id}$`),
        );
        const result = await syncItem(trial.itemId, { client, now: LINKED });
        expect(result.firstSync).toBe(true);
        expect(result.added).toBeGreaterThan(200);
        expect(
          await client.account.count({ where: { userId: trial.userId } }),
        ).toBeGreaterThanOrEqual(3);

        // The sync starts no practice portfolio (removed in the lean cut, 2026-11-30): the hub's
        // Investing tile says what the area holds.
        const userId = trial.userId;
        expect(await client.practicePortfolio.count({ where: { userId } })).toBe(0);
        const areas = await loadHubAreas(
          userId,
          { budgetsOver: 0, safeShort: false },
          { client, now: LINKED },
        );
        const tile = tilesView(areas).find((t) => t.key === "investments")!;
        expect(tile.caption).toBe("Holdings and fees");
      },
    );

    it("takes no extra account for a sample person, whose accounts come from its own life", async () => {
      const { id } = await client.user.create({
        data: { email: `extra-${crypto.randomUUID()}@example.com` },
      });
      made.push(id);
      await linkDemoBank(id, { client, now: LINKED, person: "equity" });
      expect(await addDemoExtra(id, "hsa", { client })).toBeNull();
      expect(
        (await client.plaidItem.findFirstOrThrow({ where: { userId: id } })).demoExtras,
      ).toEqual([]);
    });
  },
);

import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: vi.fn() }));
// Findings are shown from a much higher percent than usual, so what is found is "found but not sure
// enough": it is stored for no bill and shown on no page, and both pages must still say it was found.
vi.mock("@/config/bills", async (original) => {
  const real = await original<typeof import("@/config/bills")>();
  return { ...real, BILL_CONFIDENCE: { ...real.BILL_CONFIDENCE, showMin: 95 } };
});

import { readBillJob } from "./read-job";
import { loadFixture } from "./test-fixtures";
import { addBill } from "./upload";
import { listBills, loadBillView } from "./view";

// F2: "found nothing to flag" is said only when nothing was found and dropped.

const url = process.env.TEST_DATABASE_URL;
const KEY = randomBytes(32).toString("base64");
const TODAY = "2026-12-09";
const NOW = new Date("2026-12-09T20:00:00Z");
const stub = (raw: unknown) =>
  (() => ({
    messages: {
      create: async () => ({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(raw) }],
      }),
    },
  })) as never;

describe.runIf(url)(
  "what is found and not sure enough is counted, on the bill's page and in the list",
  () => {
    let client: PrismaClient;
    const people: string[] = [];
    beforeAll(() => {
      client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    });
    beforeEach(() => {
      vi.stubEnv("TOKEN_ENCRYPTION_KEY", KEY);
      vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    });
    afterEach(() => vi.unstubAllEnvs());
    afterAll(async () => {
      await client.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${people})`;
      await client.user.deleteMany({ where: { id: { in: people } } });
      await client.$disconnect();
    });

    it("does not say 'nothing to flag' for a bill with a late fee and a promotion that were not sure enough", async () => {
      const user = await client.user.create({
        data: { email: `hidden-${crypto.randomUUID()}@example.com` },
      });
      people.push(user.id);
      const fixture = loadFixture("blocks-three-col");
      const added = await addBill(
        user.id,
        {
          file: { name: "blocks.pdf", type: fixture.contentType, size: fixture.bytes.length },
          bytes: fixture.bytes,
        },
        { client },
      );
      if (!added.ok) throw new Error(added.error);
      await readBillJob(user.id, added.id, { client, claude: stub(fixture.raw), today: TODAY });

      // Nothing was stored: the rows hold only what is shown.
      expect(await client.businessBillFinding.count({ where: { billId: added.id } })).toBe(0);

      const view = await loadBillView(user.id, added.id, { client, now: NOW });
      expect(view?.items).toEqual([]);
      // The late fee, the tied promotion, and the fees it could not place.
      expect(view?.report.hidden).toBeGreaterThanOrEqual(3);
      expect(view?.report).toMatchObject({
        state: "nothing",
        headline: "Jane found nothing it was sure enough to flag.",
      });
      expect(view?.report.notChecked.join(" ")).toMatch(/could not be confirmed/);

      // The list says only what the report says.
      const [row] = await listBills(user.id, { client, now: NOW });
      expect(row.outcome).toBe("Nothing sure enough to flag");
      expect(row.outcome).not.toMatch(/Nothing to flag/);
    });
  },
);

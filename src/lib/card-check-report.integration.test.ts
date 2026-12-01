import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { CARD_CHECK_MODE } from "@/config/detection";
import { checkerLine } from "./card-check-report";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-02T12:00:00Z");
const DAY = 86_400_000;

describe("the checker's mode today", () => {
  it("is report: no card a person sees can be hidden by the checker", () => {
    expect(CARD_CHECK_MODE).toBe("report");
  });
});

describe.runIf(url)("the line on /admin/health about the checker", () => {
  let client: PrismaClient;
  const code = `ZZ${crypto
    .randomUUID()
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "A")}`;

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await client.opsEvent.createMany({
      data: [
        { kind: "card_check_failed", code, createdAt: new Date(NOW.getTime() - 1 * DAY) },
        { kind: "card_check_failed", code, createdAt: new Date(NOW.getTime() - 3 * DAY) },
        // Older than a week: not counted.
        { kind: "card_check_failed", code, createdAt: new Date(NOW.getTime() - 9 * DAY) },
      ],
    });
  });
  afterAll(async () => {
    await client.opsEvent.deleteMany({ where: { code } });
    await client.$disconnect();
  });

  it("says report mode, hides nothing, and counts the last 7 days by type", async () => {
    const line = await checkerLine({ client, now: NOW });
    expect(line).toContain("report mode");
    expect(line).toContain("hides nothing");
    expect(line).toContain(`${code} 2`);
    expect(line).not.toContain(`${code} 3`);
  });
});

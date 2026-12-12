import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// The page's side of the one day rule (the engine's side is evening.integration.test.ts): the practice vendor's own day, which is UTC's (the way the demo
// bank posts on its own day). The deal, the next bill's date, the check on it and every day the page
// prints agree, even when the deal is struck in the evening in Los Angeles, which is already the next
// day in UTC, and across a month end and a year end.

vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: () => {
    throw new Error("A practice case reached the mail provider");
  },
}));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("A practice case reached Anthropic");
    }
  },
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
const app = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return app.client;
  },
}));

import { addDays } from "@/lib/dates";
import { ownerStamp } from "../ids";
import { nextJobOf, playNext } from "./clock";
import { longDate } from "./words";
import { practiceReport } from "./report";
import { startPractice } from "./start";
import { seedOwner } from "./test-world";

const url = process.env.TEST_DATABASE_URL;
const START = new Date("2026-12-18T15:00:00Z");

describe.runIf(url)("a practice case's days on the page, struck in the evening", () => {
  let client: PrismaClient;
  const owners: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    app.client = client;
    vi.stubEnv("BUSINESS", "1");
  });
  afterAll(async () => {
    const mine = await client.user.findMany({
      where: {
        OR: [
          { id: { in: owners } },
          ...owners.map((id) => ({ id: { startsWith: ownerStamp(id) } })),
        ],
      },
      select: { id: true },
    });
    const all = mine.map((u) => u.id);
    await client.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${all})`;
    await client.user.deleteMany({ where: { id: { in: all } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  // 02:30Z is 6:30pm the day before in Los Angeles in winter, 7:30pm in summer.
  const DAYS = ["2026-12-31", "2027-01-31", "2028-02-29"];

  it.each(DAYS)(
    "the acceptance on %s at 02:30Z, the next bill and the page's days all agree, and it ends proven",
    async (day) => {
      const owner = await seedOwner(client, "Springfield Dental", { promotion: true });
      owners.push(owner.ownerId);
      const started = await startPractice(
        owner.ownerId,
        { billId: owner.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
        { client, now: START },
      );
      if (!started.ok) throw new Error(started.why);
      const { practiceId } = started;

      // Play the case; the acceptance leaves at 02:30Z on `day`.
      const evening = new Date(`${day}T02:30:00.000Z`);
      for (let i = 0; i < 40; i++) {
        const job = await nextJobOf(practiceId, client);
        if (!job) break;
        // The desk's reply is what the acceptance answers, and it is handled at the reply's own time.
        const sentDeal = await client.caseEvent.count({
          where: { userId: practiceId, type: "acceptance_sent" },
        });
        if (job.kind === "agent_simulated_reply" && sentDeal === 0) {
          await client.job.update({ where: { id: job.id }, data: { runAt: evening } });
        }
        const played = await playNext(owner.ownerId, practiceId, { client });
        if (!played.played) break;
      }

      const deal = await client.caseEvent.findFirstOrThrow({
        where: { userId: practiceId, type: "acceptance_sent" },
      });
      expect(deal.createdAt.toISOString()).toBe(evening.toISOString());
      const billOn = (deal.payload as { billOn: string }).billOn;
      // The deal's day is UTC's day, and the bill comes 30 days on from it.
      expect(billOn).toBe(addDays(day, 30));

      const nextRow = await client.businessBill.findFirstOrThrow({
        where: { userId: practiceId, fileName: { endsWith: ":next" } },
      });
      expect(nextRow.billDate!.toISOString().slice(0, 10)).toBe(billOn);
      const checked = await client.caseEvent.findFirstOrThrow({
        where: { userId: practiceId, type: "bill_checked" },
      });
      expect(checked.payload).toMatchObject({ result: "proven" });

      // The page: the same days, in words and in "Day N", 30 apart.
      const report = await practiceReport(owner.ownerId, practiceId, client);
      expect(report?.verdict).toBe("proven");
      expect(report?.bills.next?.billDate).toBe(billOn);
      expect(longDate(report!.bills.next!.billDate!)).toBe(longDate(addDays(day, 30)));
      const dealItem = report!.timeline.find((t) => t.seq === deal.seq)!;
      const checkItem = report!.timeline.find((t) => t.seq === checked.seq)!;
      expect(checkItem.day - dealItem.day).toBe(30);
      // The deal's own day on the page is `day` counted from the first day.
      const began = report!.timeline[0]!.at;
      const dayOf = (d: Date) =>
        Math.round(
          (Date.parse(d.toISOString().slice(0, 10)) -
            Date.parse(began.toISOString().slice(0, 10))) /
            86_400_000,
        );
      expect(dealItem.day).toBe(dayOf(evening));
    },
    60_000,
  );
});

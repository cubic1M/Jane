import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { createCheckPerson, deleteCheckPerson } from "@/lib/jane-agent/checks/person";
import { answerTaxIntent } from "@/lib/jane-agent/tax-answer";
import { loadSelfEmployed, saveMiles } from "@/lib/self-employed";
import { loadTaxEstimate } from "@/lib/tax-estimate";

// Walk fault 1 (Nov 28): a mileage entry made in January replaced the miles of the year before.
// Miles are kept for each tax year now; the entry's own year is the person's calendar year, and a
// year whose IRS rate is not published yet keeps its miles but prices none of them.
const url = process.env.TEST_DATABASE_URL;
const MADE = new Date("2026-12-10T18:00:00Z");
const DEC_20 = new Date("2026-12-20T18:00:00Z");
const JAN15 = new Date("2027-01-15T18:00:00Z");
const MILEAGE_W_N =
  "Jane doesn't have the IRS's 2027 mileage rate yet, so it hasn't counted those miles.";
const day = (n: number) => new Date(Date.UTC(2026, 11, 28 + n, 18, 0, 0));

describe.runIf(url)("business miles are kept for each tax year", { timeout: 240_000 }, () => {
  let client: PrismaClient;
  let freelancer: string;
  let nobody: string;

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    freelancer = await createCheckPerson({ client, now: MADE, person: "freelancer" });
    nobody = await createCheckPerson({ client, now: MADE, person: "freelancer" });
    await saveMiles(freelancer, 1_200, { client, now: DEC_20, via: "chat" });
  });

  afterAll(async () => {
    for (const id of [freelancer, nobody]) {
      if (id) await deleteCheckPerson(id, { client }).catch(() => {});
    }
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("a January entry for 2027 leaves the 2026 miles and the 2026 estimate alone", async () => {
    const before = await loadTaxEstimate(freelancer, { client, now: JAN15 });
    const beforeView = await loadSelfEmployed(freelancer, { client, now: JAN15 });
    expect(before.year).toBe(2026);
    expect(beforeView.mileage).toEqual({ miles: 1_200, deductionCents: 87_000, awaited: null });

    expect(await saveMiles(freelancer, 10, { client, now: JAN15, via: "chat", add: true })).toBe(
      10,
    );

    const after = await loadTaxEstimate(freelancer, { client, now: JAN15 });
    expect(after.estimate.totalTaxCents).toBe(before.estimate.totalTaxCents);
    expect(after.estimate.refundCents).toBe(before.estimate.refundCents);
    const afterView = await loadSelfEmployed(freelancer, { client, now: JAN15 });
    expect(afterView.mileage).toEqual({ miles: 1_200, deductionCents: 87_000, awaited: null });
  });

  it("the chat counts the person's own calendar year: 10 miles in 2027, none priced, and says why", async () => {
    const reply = await answerTaxIntent(
      freelancer,
      { kind: "tax", ask: "miles", miles: null } as never,
      { client, now: JAN15 } as never,
    );
    expect(reply.body).toContain("You've logged 10 business miles this year.");
    expect(reply.body).toContain(MILEAGE_W_N);
    expect(reply.body).not.toMatch(/\$\d/);
  });

  it("a person with no miles in 2027 is told the rate is awaited, not 'worth about $0'", async () => {
    const reply = await answerTaxIntent(
      nobody,
      { kind: "tax", ask: "miles", miles: null } as never,
      { client, now: JAN15 } as never,
    );
    expect(reply.body).toContain("You've logged 0 business miles this year.");
    expect(reply.body).toContain(MILEAGE_W_N);
    expect(reply.body).not.toContain("worth about");
    expect(reply.body).not.toMatch(/\$\d/);
  });

  it("the miles box on the page saves to the year it names (2026 in January)", async () => {
    await saveMiles(freelancer, 1_300, { client, now: JAN15, via: "page" });
    const view = await loadSelfEmployed(freelancer, { client, now: JAN15 });
    expect(view.year).toBe(2026);
    expect(view.mileage.miles).toBe(1_300);
    // The 2027 entry from the chat is still there.
    const row = await client.taxProfile.findFirst({ where: { userId: freelancer } });
    expect(row?.businessMilesByYear).toEqual({ "2026": 1_300, "2027": 10 });
  });

  it("an old row (only the old slot) reads as the year it was entered for", async () => {
    await client.taxProfile.upsert({
      where: { userId: nobody },
      create: {
        userId: nobody,
        businessMiles: 800,
        businessMilesYear: 2026,
        businessMilesByYear: {},
      },
      update: { businessMiles: 800, businessMilesYear: 2026, businessMilesByYear: {} },
    });
    const view = await loadSelfEmployed(nobody, { client, now: JAN15 });
    expect(view.mileage.miles).toBe(800);
    // A later entry for 2027 keeps those 2026 miles in the object.
    await saveMiles(nobody, 5, { client, now: JAN15, via: "chat" });
    const row = await client.taxProfile.findFirst({ where: { userId: nobody } });
    expect(row?.businessMilesByYear).toEqual({ "2026": 800, "2027": 5 });
    expect((await loadSelfEmployed(nobody, { client, now: JAN15 })).mileage.miles).toBe(800);
  });

  it("a page save for one year and a chat save for another, at once, both stay", async () => {
    await Promise.all([
      saveMiles(nobody, 900, { client, now: JAN15, via: "page" }),
      saveMiles(nobody, 6, { client, now: JAN15, via: "chat", add: true }),
    ]);
    const row = await client.taxProfile.findFirst({ where: { userId: nobody } });
    expect(row?.businessMilesByYear).toEqual({ "2026": 900, "2027": 11 });
  });

  it("Dec 28 to Jan 20: the 2026 miles never move, and the entry lands in the person's own year (3pm = 7pm)", async () => {
    const seen = new Set<string>();
    for (let n = 0; n <= 23; n++) {
      const now = day(n);
      const view = await loadSelfEmployed(freelancer, { client, now });
      const tax = await loadTaxEstimate(freelancer, { client, now });
      expect(view.year, `day ${n}`).toBe(2026);
      expect(view.mileage.miles, `day ${n}`).toBe(1_300);
      seen.add(`${tax.estimate.totalTaxCents}`);
    }
    // 2026's tax does not move across the year's turn because of the miles.
    expect(seen.size).toBe(1);

    // Dec 31 at 3pm and at 7pm in Los Angeles (23:00Z and 03:00Z) are the same day for the person:
    // the same year, the same 2026 estimate.
    const threePm = new Date("2026-12-31T23:00:00Z");
    const sevenPm = new Date("2027-01-01T03:00:00Z");
    const a = await answerTaxIntent(
      freelancer,
      { kind: "tax", ask: "miles", miles: null } as never,
      { client, now: threePm } as never,
    );
    const b = await answerTaxIntent(
      freelancer,
      { kind: "tax", ask: "miles", miles: null } as never,
      { client, now: sevenPm } as never,
    );
    expect(a.body).toBe(b.body);
    expect(a.body).toContain("You've logged 1,300 business miles this year");
    expect(a.body).toContain("worth about $943");
    const [one, two] = [threePm, sevenPm].map((now) =>
      loadTaxEstimate(freelancer, { client, now }),
    );
    expect((await one).estimate.totalTaxCents).toBe((await two).estimate.totalTaxCents);
  });
});

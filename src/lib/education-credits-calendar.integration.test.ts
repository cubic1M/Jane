import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const spies = vi.hoisted(() => ({ advice: { on: false } }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/advice-mode", async (original) => ({
  ...(await original<typeof import("@/lib/advice-mode")>()),
  adviceMode: vi.fn(async () => spies.advice.on),
}));

import { detectFor } from "@/lib/suggestions";
import { linkDemoBank } from "@/lib/plaid/demo";
import { syncItem } from "@/lib/plaid/sync";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { stubTestKeys } from "@/lib/__fixtures__/env";

// The education credits across the year's end (tax roadmap T14, "frozen calendar sweep"): the same
// person on 2026-12-28 through 2027-01-20, at 3pm and 7pm Pacific (either side of UTC midnight), is
// told the same thing about 2026: a student's credit and card do not move, a dependent student's
// card says whose return it goes on, a nonresident student has none. 2027 has no figures of the
// student's own year yet, so it gets no card.

const url = process.env.TEST_DATABASE_URL;
const BASE = new Date("2026-11-13T15:00:00Z");
// 3pm and 7pm Pacific, each side of UTC midnight, on the days that matter.
const MOMENTS = [
  "2026-12-28T23:00:00Z",
  "2026-12-31T23:00:00Z",
  "2027-01-01T03:00:00Z",
  "2027-01-01T23:00:00Z",
  "2027-01-02T03:00:00Z",
  "2027-01-20T23:00:00Z",
].map((t) => new Date(t));
const CARD = "taxes:education_credit:2026";

const STUDENT: [string, unknown][] = [
  ["residency.status", "citizen_or_green_card"],
  ["filing.status", "single"],
  ["filing.claimed_as_dependent", "no"],
  ["person.half_time", true],
  ["person.degree_program", "undergrad"],
  ["person.postsecondary_years_before", 1],
  ["person.aotc_years_claimed", 0],
  ["person.birth_date", "1998-06-01"],
  ["person.ssn_valid_for_work", "yes"],
  ["edu.qualified_expenses_paid", 600_000],
  ["edu.tax_free_scholarships", 200_000],
];

describe.runIf(url)("the education credits across the year's end", { timeout: 600_000 }, () => {
  let client: PrismaClient;
  const made: string[] = [];
  const plaid = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("no plaid");
      },
    },
  ) as PlaidApi;

  async function person(facts: [string, unknown][]) {
    const user = await client.user.create({
      data: { email: `education-calendar-${crypto.randomUUID()}@example.com` },
    });
    made.push(user.id);
    const { itemId } = await linkDemoBank(user.id, { client, now: BASE, person: "renter" });
    await syncItem(itemId, { client, api: plaid, now: BASE });
    for (const [key, value] of facts)
      await client.taxFact.create({
        data: {
          userId: user.id,
          taxYear: key === "person.birth_date" ? 0 : 2026,
          key,
          value: { v: value } as never,
          status: "known",
          origin: key === "edu.qualified_expenses_paid" ? "document" : "answer",
          confidence: 100,
          asOf: new Date("2026-11-13"),
        },
      });
    return user.id;
  }

  const cardAt = async (userId: string, now: Date) => {
    const { suggestions } = await detectFor(userId, { client, now });
    return suggestions.filter((s) => s.topic === "education_credit");
  };

  beforeAll(() => {
    stubTestKeys();
    vi.stubEnv("DEMO_BANK", "1");
    vi.stubEnv("AUTH_SECRET", "test-secret-for-unsubscribe-links");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("a student: the same card and the same credit on every day", async () => {
    const id = await person(STUDENT);
    const seen = new Set<string>();
    const credits = new Set<number>();
    for (const now of MOMENTS) {
      const cards = await cardAt(id, now);
      expect(
        cards.map((c) => c.id),
        now.toISOString(),
      ).toEqual([CARD]);
      seen.add(cards[0].title);
      const view = await loadTaxEstimate(id, { client, now, year: 2026 });
      credits.add(
        view.estimate.ruleCredits?.applied.find((a) => a.ruleId === "aotc")?.amountCents ?? -1,
      );
    }
    expect([...seen]).toHaveLength(1);
    expect([...credits]).toEqual([250_000]);
  });

  it("a dependent student: the card says it goes on someone else's return, and no credit is counted", async () => {
    const id = await person(
      STUDENT.map(([k, v]): [string, unknown] =>
        k === "filing.claimed_as_dependent" ? [k, "yes"] : [k, v],
      ),
    );
    for (const now of MOMENTS) {
      const cards = await cardAt(id, now);
      expect(
        cards.map((c) => c.id),
        now.toISOString(),
      ).toEqual([CARD]);
      expect(cards[0].title).toMatch(/return of whoever lists you as a dependent/);
      const view = await loadTaxEstimate(id, { client, now, year: 2026 });
      expect(view.estimate.ruleCredits?.applied.filter((a) => a.ruleId === "aotc") ?? []).toEqual(
        [],
      );
    }
  });

  it("a nonresident student: no card on any day", async () => {
    const id = await person(
      STUDENT.map(([k, v]): [string, unknown] =>
        k === "residency.status" ? [k, "student_visa"] : [k, v],
      ).concat([["residency.first_visa_year", 2024]]),
    );
    for (const now of MOMENTS) expect(await cardAt(id, now), now.toISOString()).toEqual([]);
  });
});

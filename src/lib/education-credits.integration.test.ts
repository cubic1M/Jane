import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const spies = vi.hoisted(() => ({ track: vi.fn(), logAudit: vi.fn(), advice: { on: false } }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: spies.track }));
vi.mock("@/lib/audit", () => ({
  logAudit: spies.logAudit,
  SYSTEM_ACTOR: { type: "system", id: null },
}));
vi.mock("@/lib/advice-mode", async (original) => ({
  ...(await original<typeof import("@/lib/advice-mode")>()),
  adviceMode: vi.fn(async () => spies.advice.on),
}));

import { educationChoice } from "@/planning/family-taxes";
import { forRealAccount, scanSuggestions } from "@/lib/suggestions";
import { linkDemoBank } from "@/lib/plaid/demo";
import { syncItem } from "@/lib/plaid/sync";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { stubTestKeys } from "@/lib/__fixtures__/env";

// The education credits end to end (tax roadmap T14), through the real nightly scan and the real
// estimate, with the real rules: the card, the stored finding and the estimate's credit line are one
// figure; the old unyeared card is retired and a person who answered it is not asked again.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-13T15:00:00Z");
const NEW_KEY = "taxes:education_credit:2026";
const OLD_KEY = "taxes:education_credit";

describe.runIf(url)("the education credits", { timeout: 240_000 }, () => {
  let client: PrismaClient;
  let userId: string;
  const plaid = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("no plaid");
      },
    },
  ) as PlaidApi;

  const tell = (key: string, value: unknown, origin = "answer") =>
    client.taxFact.create({
      data: {
        userId,
        taxYear: key === "person.birth_date" ? 0 : 2026,
        key,
        value: { v: value } as never,
        status: "known",
        origin,
        confidence: 100,
        asOf: new Date("2026-11-13"),
      },
    });
  const cards = (key: string) => client.suggestion.findMany({ where: { userId, key } });

  beforeAll(async () => {
    stubTestKeys();
    vi.stubEnv("DEMO_BANK", "1");
    vi.stubEnv("AUTH_SECRET", "test-secret-for-unsubscribe-links");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = await client.user.create({
      data: { email: `education-credits-${crypto.randomUUID()}@example.com` },
    });
    userId = user.id;
    const { itemId } = await linkDemoBank(userId, { client, now: NOW, person: "renter" });
    await syncItem(itemId, { client, api: plaid, now: NOW });
    // A 28-year-old undergraduate in the first years who files alone: $6,000 on a 1098-T, $2,000 of
    // it a tax-free scholarship.
    await tell("residency.status", "citizen_or_green_card");
    await tell("filing.status", "single");
    await tell("filing.claimed_as_dependent", "no");
    await tell("person.half_time", true);
    await tell("person.degree_program", "undergrad");
    await tell("person.postsecondary_years_before", 1);
    await tell("person.aotc_years_claimed", 0);
    await tell("person.birth_date", "1998-06-01");
    await tell("person.ssn_valid_for_work", "yes");
    await tell("edu.qualified_expenses_paid", 600_000, "document");
    await tell("edu.tax_free_scholarships", 200_000);
  });
  afterAll(async () => {
    if (userId) await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("the card, the stored finding and the estimate say one figure", async () => {
    await client.suggestion.deleteMany({ where: { userId, topic: "education_credit" } });
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    const [card] = await cards(NEW_KEY);
    expect(card, "a card for the year").toBeDefined();
    expect(card.title).toMatch(/American opportunity credit may fit your 2026 return/);
    expect(forRealAccount(card)).toBe(true);
    expect(card.why).toContain("$2,500");
    // The old card is gone: one card for one credit.
    expect(await cards(OLD_KEY)).toHaveLength(0);
    const finding = await client.taxFinding.findFirstOrThrow({
      where: { userId, ruleId: "aotc", taxYear: 2026 },
    });
    const view = await loadTaxEstimate(userId, { client, now: NOW });
    const line = view.estimate.ruleCredits?.applied.find((a) => a.ruleId === "aotc");
    expect(line?.amountCents).toBe(finding.amountHighCents);
    expect(finding.amountHighCents).toBe(250_000);
    // The prior-return and family comparison read the same arithmetic.
    const choice = educationChoice({
      estimate: view.input,
      tuitionCents: 400_000,
      student: { yearsOfCollegeBefore: 1, halfTime: true },
      residency: "citizen",
    });
    expect(choice?.sides[0].label).toContain("$2,500");
  });

  it("a person who answered the old card is not asked again", async () => {
    await client.suggestion.deleteMany({ where: { userId, topic: "education_credit" } });
    await client.suggestion.create({
      data: {
        userId,
        key: OLD_KEY,
        capability: "taxes",
        topic: "education_credit",
        title: "The lifetime learning credit may come to about $400",
        headline: "Check the education credit",
        short: "x",
        why: "x",
        worthCents: 40_000,
        worthKind: "earns",
        confidencePercent: 60,
        confidenceReason: "x",
        actionLabel: "See your taxes",
        actionHref: "/taxes",
        urgency: "later",
        status: "no",
        answeredAt: NOW,
        score: 0,
      } as never,
    });
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    expect(await cards(NEW_KEY)).toHaveLength(0);
    // The finding is still kept: only the card is not offered again.
    expect(
      await client.taxFinding.count({ where: { userId, ruleId: "aotc", taxYear: 2026 } }),
    ).toBe(1);
  });
});

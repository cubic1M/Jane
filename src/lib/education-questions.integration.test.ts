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

import { QUESTIONS } from "@/config/questions";
import { linkDemoBank } from "@/lib/plaid/demo";
import { syncItem } from "@/lib/plaid/sync";
import { answerQuestion } from "@/lib/questions";
import { scanSuggestions } from "@/lib/suggestions";
import { clearCorrection } from "@/lib/profile";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { stubTestKeys } from "@/lib/__fixtures__/env";

// The education credit's "cannot tell yet" becomes a question about the one missing fact, and the
// answers settle it (tax roadmap T14): the card waits, the three questions are asked in the person's
// own words, the answers move the finding to yes, the card to "may fit" and the estimate counts the
// credit; Forget takes an answer back and the card waits again.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-13T15:00:00Z");
const CARD = "taxes:education_credit:2026";

describe.runIf(url)("the education questions", { timeout: 300_000 }, () => {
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
  const card = () => client.suggestion.findFirst({ where: { userId, key: CARD } });
  const finding = () =>
    client.taxFinding.findFirstOrThrow({ where: { userId, ruleId: "aotc", taxYear: 2026 } });
  const answer = (fact: string, value: string) => {
    const spec = QUESTIONS.find((q) => q.fact === fact)!;
    return answerQuestion(
      userId,
      fact as never,
      // The position a person taps, counted from 1.
      spec.choices.findIndex((c) => c.value === value) + 1,
      { client, now: NOW },
    );
  };

  beforeAll(async () => {
    stubTestKeys();
    vi.stubEnv("DEMO_BANK", "1");
    vi.stubEnv("AUTH_SECRET", "test-secret-for-unsubscribe-links");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = await client.user.create({
      data: { email: `education-questions-${crypto.randomUUID()}@example.com` },
    });
    userId = user.id;
    const { itemId } = await linkDemoBank(userId, { client, now: NOW, person: "renter" });
    await syncItem(itemId, { client, api: plaid, now: NOW });
    await tell("residency.status", "citizen_or_green_card");
    await tell("filing.status", "single");
    await tell("filing.claimed_as_dependent", "no");
    await tell("person.half_time", true);
    await tell("person.degree_program", "undergrad");
    await tell("person.birth_date", "1998-06-01");
    await tell("edu.qualified_expenses_paid", 600_000, "document");
    await tell("edu.tax_free_scholarships", 200_000);
  });
  afterAll(async () => {
    if (userId) await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("waits for three facts, and says so", async () => {
    await client.suggestion.deleteMany({ where: { userId, topic: "education_credit" } });
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    const row = await card();
    expect(row?.title).toMatch(/can't tell yet/);
    expect((await finding()).outcome).toBe("unknown");
    expect((await finding()).missing).toEqual(
      expect.arrayContaining([
        "self/person.postsecondary_years_before",
        "self/person.aotc_years_claimed",
        "self/person.ssn_valid_for_work",
      ]),
    );
  });

  it("the three answers settle it: the card says it may fit and the estimate counts it", async () => {
    expect((await answer("college_year", "2")).answered).toBe(true);
    expect((await answer("aotc_years", "no")).answered).toBe(true);
    expect((await answer("ssn_valid_for_work", "yes")).answered).toBe(true);
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    expect((await card())?.title).toMatch(/may fit your 2026 return/);
    const f = await finding();
    expect(f.outcome).toBe("yes");
    expect(f.amountHighCents).toBe(250_000);
    const view = await loadTaxEstimate(userId, { client, now: NOW });
    expect(view.estimate.ruleCredits?.applied.find((a) => a.ruleId === "aotc")?.amountCents).toBe(
      250_000,
    );
  });

  it("taking an answer back (Forget) puts the card back to waiting", async () => {
    await clearCorrection(userId, "college_year", { client, now: NOW });
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    expect((await finding()).outcome).toBe("unknown");
    expect((await card())?.title).toMatch(/can't tell yet/);
  });
});

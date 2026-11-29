import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const spies = vi.hoisted(() => ({ track: vi.fn(), logAudit: vi.fn(), advice: { on: true } }));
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
// The catalogue has no rule until the credit steps, so one toy rule stands in for them: a card
// filed under "education credit", for 2026 only.
vi.mock("@/planning/tax-engine/catalogue", async (original) => {
  const real = await original<typeof import("@/planning/tax-engine/catalogue")>();
  const { TOY_STUDENT_RULE } = await import("@/planning/tax-engine/toy-rules");
  return {
    ...real,
    TAX_RULES: [{ ...TOY_STUDENT_RULE, topic: "education_credit", years: [2026] }],
  };
});

import { DEMO_ADVICE_LABEL } from "@/config/advice";
import { forRealAccount, scanSuggestions } from "@/lib/suggestions";
import { linkDemoBank } from "@/lib/plaid/demo";
import { syncItem } from "@/lib/plaid/sync";
import { forgetToldRecord } from "@/lib/tax-facts/through";
import { stubTestKeys } from "@/lib/__fixtures__/env";

// "A toy rule's card appears for a sample person, passes forRealAccount, and is stored once across
// three scans" (tax roadmap T12), through the real nightly scan: the card, the finding behind it,
// the audit line and the analytics event, for a real account and for a demo one.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-13T15:00:00Z");
const KEY = "taxes:education_credit:2026";

describe.runIf(url)("the scan stores what the rules find", { timeout: 180_000 }, () => {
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

  const cards = () => client.suggestion.findMany({ where: { userId, key: KEY } });
  const findings = () => client.taxFinding.findMany({ where: { userId } });
  const answer = (key: string, value: unknown) =>
    client.taxFact.create({
      data: {
        userId,
        taxYear: 2026,
        key,
        value: { v: value } as never,
        status: "known",
        origin: "answer",
        confidence: 100,
        asOf: new Date("2026-11-13"),
      },
    });

  beforeAll(async () => {
    stubTestKeys();
    vi.stubEnv("DEMO_BANK", "1");
    vi.stubEnv("AUTH_SECRET", "test-secret-for-unsubscribe-links");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const user = await client.user.create({
      data: { email: `tax-findings-scan-${crypto.randomUUID()}@example.com` },
    });
    userId = user.id;
    const { itemId } = await linkDemoBank(userId, { client, now: NOW, person: "renter" });
    await syncItem(itemId, { client, api: plaid, now: NOW });
  });
  beforeEach(() => {
    spies.advice.on = true;
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("a card that can't tell yet, stored once across three scans, with its finding", async () => {
    spies.advice.on = false;
    // The first sync already scanned once (in demo advice): start from nothing.
    await client.taxFinding.deleteMany({ where: { userId } });
    await client.suggestion.deleteMany({ where: { userId, key: KEY } });
    for (let i = 0; i < 3; i += 1)
      await scanSuggestions(userId, { client, now: NOW, learn: false });
    const stored = await cards();
    expect(stored).toHaveLength(1);
    expect(stored[0].topic).toBe("education_credit");
    expect(
      forRealAccount({
        ...stored[0],
        title: stored[0].title,
        headline: stored[0].headline,
        short: stored[0].short,
        why: stored[0].why,
      }),
    ).toBe(true);
    expect(stored[0].title).toMatch(/can't tell yet/);
    expect(stored[0].confidencePercent).toBeGreaterThan(0);
    const rows = await findings();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ruleId: "toy.student", taxYear: 2026, outcome: "unknown" });
    expect(rows[0].missing).toEqual(["self/person.half_time"]);
    expect(spies.logAudit.mock.calls.filter((c) => c[1] === "tax_finding_changed")).toHaveLength(1);
    expect(spies.track.mock.calls.filter((c) => c[1] === "tax_finding_shown")).toHaveLength(1);
  });

  it("an answer turns it into a 'may fit' card: the same card, the finding moves to yes", async () => {
    spies.advice.on = false;
    // Its own start, whatever ran before: no answers, the finding unknown.
    await client.taxFact.deleteMany({
      where: { userId, key: { in: ["person.half_time", "filing.status"] }, origin: "answer" },
    });
    await client.taxFinding.deleteMany({ where: { userId } });
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    expect((await findings())[0].outcome).toBe("unknown");
    spies.logAudit.mockClear();
    await answer("person.half_time", true);
    await answer("filing.status", "single");
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    const stored = await cards();
    expect(stored).toHaveLength(1);
    expect(stored[0].title).toMatch(/may fit your 2026 return/);
    expect(stored[0].why).not.toContain(DEMO_ADVICE_LABEL);
    expect(forRealAccount(stored[0])).toBe(true);
    const [row] = await findings();
    expect(row.outcome).toBe("yes");
    expect(row.shownOutcome).toBe("yes");
    const moves = spies.logAudit.mock.calls
      .filter((c) => c[1] === "tax_finding_changed")
      .map((c) => `${c[3].from}>${c[3].to}`);
    expect(moves).toEqual(["unknown>yes"]);
  });

  it("in demo advice the card is labelled", async () => {
    spies.advice.on = true;
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    const [card] = await cards();
    expect(card.why).toContain(DEMO_ADVICE_LABEL);
  });

  it("Forget deletes the finding; the next scan works it out again", async () => {
    await forgetToldRecord(userId, "filing_status", { client, now: NOW });
    expect(await findings()).toHaveLength(0);
    spies.advice.on = false;
    await scanSuggestions(userId, { client, now: NOW, learn: false });
    expect(await findings()).toHaveLength(1);
  });
});

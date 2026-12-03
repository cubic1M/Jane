import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import {
  afterCancel,
  doubleCharge,
  priceRise,
  priceRiseTwice,
  trialCharge,
} from "@/lib/prefill/__fixtures__/k-findings";
import { normalizeMerchant } from "@/data-sources/merchant";
import { loadMerchantContext } from "@/lib/prefill/load/merchant";
import { loadSheet } from "@/lib/prefill/load/sheet";
import { CONTEXT_PATHS } from "@/lib/prefill/paths";

// The price-rise and refund sheets (K1, K2) against a real Postgres, for seeded people whose findings
// are the detector's own output: what the loader returns for each, that every path it returns is in the
// registry and none the sheet needs is left out by accident, the figures to the cent against the
// detector's own, and a whole sheet end to end.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-01T18:00:00Z");
const COMPANY = "Kindsco Prime";
// The detector's own finding, for a company the directory has under this test's own row.
const renamed = <T extends { evidence: unknown }>(found: T): T => ({
  ...found,
  evidence: { ...(found.evidence as object), merchant: COMPANY },
});

// What each kind of sheet needs from the loader, whatever the person: a path left out here by accident
// would leave a required blank empty.
const COMMON = ["merchant.name", "merchant.billedVia", "merchant.supportUrl"];
const NEEDS = {
  price_increase: [...COMMON, "price.before", "price.now", "price.rose_on"],
  duplicate_charge: [...COMMON, "charges.lines", "charges.total", "charges.why"],
  charge_after_cancel: [...COMMON, "charges.lines", "charges.total", "charges.why", "cancelled.on"],
  trial_conversion: [...COMMON, "charges.lines", "charges.total", "charges.why"],
} as const;

describe.runIf(url)("the price-rise and refund loaders", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  const made: string[] = [];
  const keys: string[] = [];
  const saved: Awaited<ReturnType<PrismaClient["merchant"]["findMany"]>> = [];
  const ownMerchant = async (_ignored: string, name: string) => {
    // The directory key the loader will look the charge up by.
    const key = normalizeMerchant(name)!.key;
    const before = await client.merchant.findUnique({ where: { key } });
    if (before) {
      saved.push(before);
      await client.merchant.delete({ where: { key } });
    }
    await client.merchant.create({
      data: {
        key,
        name,
        cancelUrl: `https://www.${key.replace(/ /g, "")}.example/cancel`,
        supportUrl: `https://help.${key.replace(/ /g, "")}.example`,
        supportEmail: `help@${key.replace(/ /g, "")}.example`,
        reviewedAt: NOW,
      },
    });
    keys.push(key);
  };

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    // One directory row, under a name no other test uses, so these tests never touch (or lose) a row the
    // others read from the shared table: every seeded finding is renamed to it.
    await ownMerchant("kindsco", COMPANY);
  });
  afterAll(async () => {
    await client.auditLog.deleteMany({ where: { actorId: { in: made } } });
    await client.user.deleteMany({ where: { id: { in: made } } });
    await client.merchant.deleteMany({ where: { key: { in: keys } } });
    if (saved.length > 0) await client.merchant.createMany({ data: saved });
    await client.$disconnect();
  });

  const CASES = [
    ["price_increase", priceRise],
    ["duplicate_charge", doubleCharge],
    ["charge_after_cancel", afterCancel],
    ["trial_conversion", trialCharge],
  ] as const;

  it.each(CASES)(
    "%s: every path returned is in the registry, and every path its sheet needs is returned",
    async (type, make) => {
      const found = renamed(make());
      const loaded = await loadMerchantContext(
        { type: found.type, evidence: found.evidence },
        { client },
      );
      const registry = new Set(Object.keys(CONTEXT_PATHS.merchant));
      const returned = Object.keys(loaded.context);
      expect(returned.filter((p) => !registry.has(p))).toEqual([]);
      expect(NEEDS[type].filter((p) => !returned.includes(p))).toEqual([]);
      // And none from another kind of sheet.
      const other = type === "price_increase" ? /^(charges|cancelled)\./ : /^price\./;
      expect(returned.filter((p) => other.test(p))).toEqual([]);
    },
  );

  it("the price rise's figures are the detector's own: the old price, the new price and the day it rose", async () => {
    const found = renamed(priceRise());
    const loaded = await loadMerchantContext(
      { type: found.type, evidence: found.evidence },
      { client },
    );
    expect(found.evidence.priorAverageCents).toBe(1_549);
    expect(loaded.context["price.before"]).toEqual({ value: 1_549, source: "bank" });
    expect(loaded.context["price.now"]).toEqual({ value: 1_799, source: "bank" });
    const charges = found.evidence.charges as { date: string }[];
    expect(loaded.context["price.rose_on"]).toEqual({
      value: charges
        .map((c) => c.date)
        .sort()
        .at(-1),
      source: "bank",
    });
    expect(loaded.aboutName).toBe(COMPANY);
  });

  it("two charges at the new price: the sheet's day is the first of them (and the prices are the card's own)", async () => {
    const found = renamed(priceRiseTwice());
    const loaded = await loadMerchantContext(
      { type: found.type, evidence: found.evidence },
      { client },
    );
    const days = (found.evidence.charges as { date: string }[]).map((c) => c.date);
    expect(loaded.context["price.rose_on"]).toEqual({ value: days[3], source: "bank" });
    expect(loaded.context["price.before"]).toEqual({ value: 1_549, source: "bank" });
    expect(loaded.context["price.now"]).toEqual({ value: 1_799, source: "bank" });
  });

  it("a stream known only by its averages (no dated charges): no day, and the message has no such sentence", async () => {
    const found = renamed(priceRise());
    const averagesOnly = { ...found.evidence, charges: [] };
    const loaded = await loadMerchantContext(
      { type: found.type, evidence: averagesOnly },
      { client },
    );
    expect(loaded.context).not.toHaveProperty("price.rose_on");
    expect(loaded.context["price.before"]).toEqual({ value: 1_549, source: "bank" });
  });

  it("the refund's total is the card's own figure for each kind", async () => {
    for (const make of [doubleCharge, afterCancel, trialCharge]) {
      const found = renamed(make());
      const loaded = await loadMerchantContext(
        { type: found.type, evidence: found.evidence },
        { client },
      );
      expect(loaded.context["charges.total"]?.value, found.type).toBe(found.evidence.refundCents);
    }
  });

  describe("a whole sheet, end to end", () => {
    const sheetFor = async (make: () => ReturnType<typeof priceRise>, entry: string) => {
      const found = renamed(make());
      const user = await client.user.create({
        data: { email: `kinds-${crypto.randomUUID()}@example.com`, name: "Noor Haddad" },
      });
      made.push(user.id);
      await client.account.create({
        data: { userId: user.id, source: "csv", name: "Card", type: "credit" },
      });
      const row = await client.finding.create({
        data: {
          userId: user.id,
          type: found.type,
          key: `${found.key}-${crypto.randomUUID()}`,
          title: found.title,
          annualSavingsCents: found.annualSavingsCents,
          amountCents: found.amountCents,
          confidence: found.confidence,
          evidence: found.evidence as object,
        },
      });
      return loadSheet(user.id, entry, row.id, { client, now: NOW });
    };

    it("K1: the message names both prices and the day, and the sheet counts what the bank gave", async () => {
      const loaded = await sheetFor(priceRise, "fight-price-increase");
      const text = loaded!.sheet.text;
      expect(text).toContain("The price went up from $15.49 to $17.99.");
      expect(text).toMatch(/The first charge at the new price was [A-Z][a-z]{2} \d{1,2}, \d{4}\./);
      expect(text).toContain(`Subject: Question about my new ${COMPANY} price`);
      expect(loaded!.sheet.counts.bank).toBeGreaterThanOrEqual(3);
      // No plan or price is promised or named.
      expect(text).not.toMatch(/\bwill\b|\bguarantee|\bcheaper plan with\b.*\$/);
    });

    it("K2: the message lists the charges asked back and their total, once", async () => {
      const loaded = await sheetFor(doubleCharge, "request-refund");
      const text = loaded!.sheet.text;
      expect(text).toMatch(/: \$49\.99, the second charge/);
      expect(text).toContain("refund $49.99 if they are not right");
      expect(text).toContain("It looks like I was charged twice for one purchase.");
      expect((text.match(/\$49\.99/g) ?? []).length).toBe(2);
    });

    it("K2 for a trial: the full-price charge only", async () => {
      const loaded = await sheetFor(trialCharge, "request-refund");
      const text = loaded!.sheet.text;
      expect(text).toContain("refund $12.99 if they are not right");
      expect(text).not.toContain("$1.00");
    });
  });
});

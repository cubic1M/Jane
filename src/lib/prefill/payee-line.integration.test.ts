import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import type { Candidate } from "@/detection/types";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { markDiyDone, recordDecision } from "@/lib/decisions";
import { savingsLedger } from "@/lib/ledger";
import { verifyOutcomes } from "@/lib/outcomes";
import { doubleCharge, priceRise, trialCharge } from "@/lib/prefill/__fixtures__/k-findings";
import { loadView } from "@/lib/prefill/view";

// The price-rise and refund sheets' done line (K1, K2) against a real Postgres, for seeded people whose
// findings are the detector's own output: the line before anything came, when a lower bill or a credit
// came (the row's own words once the nightly check has decided, with its day), when nothing did, and the
// same line at 3pm and 7pm Pacific across a month end.

const url = process.env.TEST_DATABASE_URL;
const PACIFIC = "America/Los_Angeles";
const K1 = "fight-price-increase";
const K2 = "request-refund";

type Charge = { id: string; date: string; amountCents: number; description: string };

describe.runIf(url)("the price-rise and refund sheets' done line", { timeout: 180_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  // A real account whose transactions are the finding's own charges; marked done at `doneInstant`.
  async function person(found: Candidate, doneInstant: string) {
    const user = await client.user.create({
      data: { email: `payee-${crypto.randomUUID()}@example.com`, timezone: PACIFIC },
    });
    created.push(user.id);
    const account = await client.account.create({
      data: { userId: user.id, source: "csv", name: "Card", type: "credit" },
    });
    const row = (date: string, description: string, amountCents: number) =>
      client.transaction.create({
        data: {
          userId: user.id,
          accountId: account.id,
          source: "csv",
          date: new Date(`${date}T00:00:00Z`),
          description,
          amountCents,
          pfcPrimary: "GENERAL_MERCHANDISE",
          pfcDetailed: "GENERAL_MERCHANDISE_ELECTRONICS",
        },
      });
    const charges = (found.evidence as { charges: Charge[] }).charges;
    for (const c of charges) await row(c.date, c.description, c.amountCents);
    const finding = await client.finding.create({
      data: {
        userId: user.id,
        type: found.type,
        key: `${found.key}-${crypto.randomUUID()}`,
        title: found.title,
        annualSavingsCents: found.annualSavingsCents,
        amountCents: found.amountCents,
        confidence: found.confidence,
        evidence: found.evidence as unknown as Prisma.InputJsonObject,
      },
      select: { ...CARD_SELECT, status: true },
    });
    const doneAt = new Date(doneInstant);
    const decided = await recordDecision(
      user.id,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client, now: new Date(doneAt.getTime() - 3_600_000) },
    );
    await markDiyDone(user.id, decided.decisionId, { client, now: doneAt });
    return {
      userId: user.id,
      findingId: finding.id,
      accountId: account.id,
      row,
      charges,
      description: charges[0].description,
    };
  }
  const status = async (p: { userId: string; findingId: string }) =>
    (
      await client.suggestionOutcome.findFirst({
        where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
      })
    )?.status;
  const lineOf = async (p: { userId: string; findingId: string }, entry: string, now: Date) =>
    (await loadView(p.userId, entry, p.findingId, { client, now }))!.check!.line;

  describe("K1: a price rise (bill_drops)", () => {
    // Netflix: $15.49 five times, then $17.99 on 2026-10-15.
    const DONE = "2026-10-16T20:00:00Z";

    it("before any bill: too early, and says when the next is due; the 'before' is the detector's own price", async () => {
      const found = priceRise();
      const p = await person(found, DONE);
      const row = await client.suggestionOutcome.findFirstOrThrow({
        where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
      });
      const watch = row.watch as { kind: string; payees: { beforeCents: number }[] };
      expect(watch.kind).toBe("bill_drops");
      expect(watch.payees[0].beforeCents).toBe(found.evidence.lastAmountCents);
      const line = await lineOf(p, K1, new Date("2026-10-20T20:00:00Z"));
      expect(line).toBe(
        "Too early to tell. No lower bill from Netflix since Oct 16, 2026; the next is due about Nov 14, 2026.",
      );
    });

    it("a lower bill came: the row's own words, with its day, the same at 3pm and 7pm Pacific across a month end", async () => {
      const lines: string[] = [];
      for (const instant of ["2026-11-30T23:00:00Z", "2026-12-01T03:00:00Z"]) {
        const p = await person(priceRise(), DONE);
        await p.row("2026-11-14", p.description, 1_549);
        const now = new Date(instant);
        await verifyOutcomes(p.userId, { client, now });
        expect(await status(p)).toBe("confirmed");
        lines.push(await lineOf(p, K1, now));
      }
      expect(lines[0]).toBe(lines[1]);
      expect(lines[0]).toBe(
        "Netflix billed $15.49 on Nov 14, 2026, under the $17.99 before. Checked on Nov 30, 2026. As of Nov 30, 2026.",
      );
      expect(lines[0]).not.toMatch(/worked|because|thanks to|Jane will/i);
    });

    it("bills at the same price: said as a fact, never that it did not work", async () => {
      const p = await person(priceRise(), DONE);
      await p.row("2026-11-14", p.description, 1_799);
      await p.row("2026-12-14", p.description, 1_799);
      const now = new Date("2026-12-16T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      expect(await status(p)).toBe("not_seen");
      expect(await lineOf(p, K1, now)).toMatch(
        /^Netflix billed \$17\.99 on Nov 14, 2026, not lower than the \$17\.99 before\. 1 more bill since, none lower enough\./,
      );
    });

    it("a request sent adds no amount: the ledger is unchanged until a bill comes in lower", async () => {
      const p = await person(priceRise(), DONE);
      const ledger = await savingsLedger(p.userId, { client });
      expect(ledger.savedCents).toBe(0);
      await p.row("2026-11-14", p.description, 1_549);
      await verifyOutcomes(p.userId, { client, now: new Date("2026-11-16T20:00:00Z") });
      expect((await savingsLedger(p.userId, { client })).savedCents).toBeGreaterThan(0);
    });
  });

  describe("K2: a refund request (refund)", () => {
    // Gadget Shop charged $49.99 twice on 2026-10-10.
    const DONE = "2026-10-16T20:00:00Z";

    it("before any credit: none yet, and until when it is looked for; the watch asks for the card's own figure", async () => {
      const found = doubleCharge();
      const p = await person(found, DONE);
      const row = await client.suggestionOutcome.findFirstOrThrow({
        where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
      });
      const watch = row.watch as { kind: string; payees: { amountCents: number }[] };
      expect(watch.kind).toBe("refund");
      expect(watch.payees[0].amountCents).toBe(found.evidence.refundCents);
      expect(await lineOf(p, K2, new Date("2026-10-20T20:00:00Z"))).toBe(
        "No refund from Gadget Shop has appeared since Oct 16, 2026; one is looked for until Dec 15, 2026.",
      );
    });

    it("a credit came: the amount to the cent from the transactions, the row's words once decided", async () => {
      const p = await person(doubleCharge(), DONE);
      await p.row("2026-10-20", p.description, -4_999);
      const now = new Date("2026-10-22T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      expect(await status(p)).toBe("confirmed");
      expect(await lineOf(p, K2, now)).toBe(
        "$49.99 came back from Gadget Shop, the latest on Oct 20, 2026. Checked on Oct 22, 2026. As of Oct 22, 2026.",
      );
    });

    it("the same line at 3pm and 7pm Pacific across a month end", async () => {
      const lines: string[] = [];
      for (const instant of ["2026-10-31T22:00:00Z", "2026-11-01T02:30:00Z"]) {
        const p = await person(doubleCharge(), DONE);
        await p.row("2026-10-20", p.description, -4_999);
        const now = new Date(instant);
        await verifyOutcomes(p.userId, { client, now });
        lines.push(await lineOf(p, K2, now));
      }
      expect(lines[0]).toBe(lines[1]);
      expect(lines[0]).toContain("Checked on Oct 31, 2026");
    });

    it("no credit in the window: said as a fact, nothing counted", async () => {
      const p = await person(doubleCharge(), DONE);
      await p.row("2026-12-20", "CORNER GROCER 42", 900);
      const now = new Date("2026-12-22T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      expect(await status(p)).toBe("not_seen");
      expect(await lineOf(p, K2, now)).toMatch(
        /^No refund from Gadget Shop appeared in the 60 days after Oct 16, 2026\./,
      );
      expect((await savingsLedger(p.userId, { client })).savedCents).toBe(0);
    });

    it("an unrelated credit, and a credit before the day it was marked, count for nothing", async () => {
      const p = await person(doubleCharge(), DONE);
      await p.row("2026-10-20", "SOMEONE ELSE REFUND", -4_999);
      await p.row("2026-10-15", p.description, -4_999);
      await verifyOutcomes(p.userId, { client, now: new Date("2026-10-25T20:00:00Z") });
      expect(await status(p)).toBe("open");
    });

    it("a trial that became a charge is watched for the credit, with the full-price figure", async () => {
      const found = trialCharge();
      const p = await person(found, DONE);
      const row = await client.suggestionOutcome.findFirstOrThrow({
        where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
      });
      const watch = row.watch as { kind: string; payees: { amountCents: number }[] };
      expect(watch.kind).toBe("refund");
      expect(watch.payees[0].amountCents).toBe(1_299);
      await p.row("2026-10-20", p.description, -1_299);
      const now = new Date("2026-10-22T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      expect(await status(p)).toBe("confirmed");
      expect(await lineOf(p, K2, now)).toMatch(/^\$12\.99 came back from Streamflix/);
    });

    it("a trial marked done before this (a stopped-charge watch on its row) gets no line rather than a wrong one", async () => {
      const p = await person(trialCharge(), DONE);
      await client.suggestionOutcome.updateMany({
        where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
        data: {
          watch: {
            kind: "charge_stops",
            payees: [{ description: "STREAMFLIX TRIAL", amountCents: 1299, perYear: 12 }],
          },
        },
      });
      const view = await loadView(p.userId, K2, p.findingId, { client, now: new Date(DONE) });
      expect(view?.check).toBeNull();
    });
  });
});

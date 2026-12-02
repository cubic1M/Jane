import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { CARD, NETFLIX, input, monthly, plaidStream } from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { markDiyDone, recordDecision } from "@/lib/decisions";
import { addDays, isoDay } from "@/lib/dates";
import { savingsRecord, verifyOutcomes } from "@/lib/outcomes";
import { loadView } from "@/lib/prefill/view";
import { localDate } from "@/lib/today";

// The cancel sheet's done line against a real Postgres, with the person's own calendar day: the
// finding is the detector's own output for a seeded person, the outcome row is the one "I did it"
// writes, the transactions are rows in the database. The sweep marks it done at 3pm and 7pm Pacific
// across month ends and a year end, where the UTC day is already the next one in the evening.

const url = process.env.TEST_DATABASE_URL;
const ENTRY = "cancel-subscription-email";
const PACIFIC = "America/Los_Angeles";

// The seeded person's subscription finding, from the detector.
const charges = monthly(8, 1549, { ...NETFLIX, accountId: CARD.id }).map((t) => ({
  ...t,
  plaidTransactionId: `plaid_${t.id}`,
}));
const detected = detect(
  input({
    transactions: charges,
    recurringStreams: [plaidStream({ transactionIds: charges.map((t) => t.plaidTransactionId!) })],
  }),
).find((c) => c.type === "subscription_review")!;

// Every instant: [the moment the person taps "I did it", their own day, the UTC day].
const INSTANTS = [
  "2026-11-01T01:00:00Z", // 6pm Oct 31 PDT
  "2026-11-01T02:30:00Z", // 7:30pm Oct 31 PDT
  "2026-11-30T23:00:00Z", // 3pm Nov 30 PST
  "2026-12-01T03:30:00Z", // 7:30pm Nov 30 PST
  "2026-12-31T23:00:00Z", // 3pm Dec 31 PST
  "2027-01-01T03:30:00Z", // 7:30pm Dec 31 PST
  "2027-02-01T03:30:00Z", // 7:30pm Jan 31 PST
  "2028-02-29T23:30:00Z", // 3:30pm Feb 29 PST (a leap day)
].map((iso) => ({ iso, local: localDate(new Date(iso), PACIFIC), utc: isoDay(new Date(iso)) }));

describe.runIf(url)(
  "the cancel sheet's done line, on the person's own day",
  { timeout: 120_000 },
  () => {
    let client: PrismaClient;
    const created: string[] = [];
    beforeAll(() => {
      client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    });
    afterAll(async () => {
      await client.user.deleteMany({ where: { id: { in: created } } });
      await client.$disconnect();
    });

    async function doneAt(doneInstant: string) {
      const doneAt = new Date(doneInstant);
      const local = localDate(doneAt, PACIFIC);
      const user = await client.user.create({
        data: { email: `check-line-${crypto.randomUUID()}@example.com`, timezone: PACIFIC },
      });
      created.push(user.id);
      // A real account: an import, so the yes is theirs to do.
      const account = await client.account.create({
        data: { userId: user.id, source: "csv", name: "Checking", type: "depository" },
      });
      const tx = (date: string, description: string, amountCents: number) =>
        client.transaction.create({
          data: {
            userId: user.id,
            accountId: account.id,
            source: "csv",
            date: new Date(`${date}T00:00:00Z`),
            description,
            amountCents,
            pfcPrimary: "ENTERTAINMENT",
            pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
          },
        });
      // Monthly charges, the last three days before they cancel.
      for (const back of [3, 33, 63, 93]) {
        await tx(addDays(local, -back), "NETFLIX.COM NETFLIX.COM CA", 1549);
      }
      const finding = await client.finding.create({
        data: {
          userId: user.id,
          type: detected.type,
          key: `${detected.key}-${crypto.randomUUID()}`,
          title: detected.title,
          annualSavingsCents: detected.annualSavingsCents,
          amountCents: detected.amountCents,
          confidence: detected.confidence,
          evidence: detected.evidence as unknown as Prisma.InputJsonObject,
        },
        select: { ...CARD_SELECT, status: true },
      });
      const decided = await recordDecision(
        user.id,
        { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
        { client },
      );
      await markDiyDone(user.id, decided.decisionId, { client, now: doneAt });
      return { userId: user.id, findingId: finding.id, local, tx };
    }

    it.each(INSTANTS)(
      "$iso: the watch starts on the person's own day ($local), shown the same on /saved and the sheet",
      async ({ iso, local }) => {
        const p = await doneAt(iso);
        const now = new Date(new Date(iso).getTime() + 3 * 86_400_000);
        const record = await savingsRecord(p.userId, { client, now });
        const row = [...record.expected, ...record.confirmed, ...record.notSeen].find(
          (o) => o.key === `finding:${p.findingId}`,
        );
        expect(row?.actedOn).toBe(local);
        const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
        expect(view?.doneOn).toBe(local);
        // Three days after: the next charge is a month off, so it is too early to tell, on every date.
        expect(view?.check?.line).toMatch(/^Too early to tell\./);
      },
    );

    it.each(INSTANTS)(
      "$iso: a charge on the UTC day counts as after only when the person's day is earlier",
      async ({ iso, local, utc }) => {
        const p = await doneAt(iso);
        // A charge dated the UTC day of the tap, and a later statement that reaches today.
        await p.tx(utc, "NETFLIX.COM NETFLIX.COM CA", 1549);
        const now = new Date(new Date(iso).getTime() + 5 * 86_400_000);
        await p.tx(addDays(isoDay(now), -1), "CORNER GROCER 42", 2500);
        const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
        const after = utc > local;
        expect(view?.check?.line.startsWith("Netflix charged $15.49 again on")).toBe(after);
        // The nightly check reads the same day: still charged (not seen) exactly when the facts say so.
        await verifyOutcomes(p.userId, { client, now });
        const outcome = await client.suggestionOutcome.findFirstOrThrow({
          where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
        });
        expect(outcome.status === "not_seen").toBe(after);
      },
    );

    it("a credit as the newest line extends how far the statements reach, so 'none since' can be said", async () => {
      const p = await doneAt("2026-12-01T03:30:00Z");
      const now = new Date("2027-01-20T20:00:00Z");
      // Only a refund (money in) after the last charge: the statement still reaches it.
      await p.tx("2027-01-19", "REFUND FROM SOMEWHERE", -500);
      const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
      expect(view?.check?.line).toMatch(/^No charge from Netflix since/);
    });

    it("reads an account linked twice once: a copy's charge is not a second charge", async () => {
      const p = await doneAt("2026-12-01T03:30:00Z");
      const now = new Date("2026-12-20T20:00:00Z");
      // The same account uploaded again (same bank, same kind, same last four): counted once. A charge
      // on its copy must not read as the charge coming back.
      const link = await client.plaidItem.create({
        data: {
          userId: p.userId,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: "x",
          institutionName: "Test Bank",
        },
      });
      const linked = await client.account.findFirstOrThrow({ where: { userId: p.userId } });
      await client.account.update({
        where: { id: linked.id },
        data: { itemId: link.id, mask: "4821", subtype: "checking", source: "plaid" },
      });
      const copy = await client.account.create({
        data: {
          userId: p.userId,
          source: "csv",
          name: "Checking",
          type: "depository",
          subtype: "checking",
          mask: "4821",
        },
      });
      await client.transaction.create({
        data: {
          userId: p.userId,
          accountId: copy.id,
          source: "csv",
          date: new Date("2026-12-10T00:00:00Z"),
          description: "NETFLIX.COM NETFLIX.COM CA",
          amountCents: 1549,
          pfcPrimary: "ENTERTAINMENT",
          pfcDetailed: "ENTERTAINMENT_TV_AND_MOVIES",
        },
      });
      const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
      expect(view?.check?.line.startsWith("Netflix charged")).toBe(false);
    });

    it("stores nothing for the line: reading the sheet twice writes no row", async () => {
      const p = await doneAt("2026-12-01T03:30:00Z");
      const now = new Date("2026-12-04T20:00:00Z");
      const count = async () => ({
        outcomes: await client.suggestionOutcome.count({ where: { userId: p.userId } }),
        facts: await client.recordFact.count({ where: { userId: p.userId } }),
      });
      const before = await count();
      await loadView(p.userId, ENTRY, p.findingId, { client, now });
      await loadView(p.userId, ENTRY, p.findingId, { client, now });
      expect(await count()).toEqual(before);
    });
  },
);

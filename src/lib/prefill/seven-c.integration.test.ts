import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import {
  CHECKING,
  CARD,
  NETFLIX,
  input,
  monthly,
  plaidStream,
  tx,
} from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { addDays, isoDay } from "@/lib/dates";
import { markDiyDone, recordDecision } from "@/lib/decisions";
import { savingsLedger } from "@/lib/ledger";
import { savedToDate } from "@/lib/membership/service";
import { feeRefundKey, savingsRecord, statementCoverage, verifyOutcomes } from "@/lib/outcomes";
import { backfillFeeRefundWatches } from "@/lib/prefill/fee-watch-backfill";
import { feeRefundWatchOf } from "@/lib/prefill/fee-watch";
import { verifiedSavings } from "@/lib/savings-proof";
import { loadView } from "@/lib/prefill/view";
import { localDate } from "@/lib/today";

// Prefill 7c against a real Postgres: one clock for the sheet and the nightly check (3pm against 7pm
// Pacific, across a month end), a request sent that adds no amount anywhere, the backfill for a message
// marked sent before the watch existed, and a message that never lists a fee the bank already credited.

const url = process.env.TEST_DATABASE_URL;
const PACIFIC = "America/Los_Angeles";
const CANCEL = "cancel-subscription-email";
const FEES = "fee-refund-request";

describe.runIf(url)("prefill 7c", { timeout: 180_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  async function newPerson() {
    const user = await client.user.create({
      data: { email: `seven-c-${crypto.randomUUID()}@example.com`, timezone: PACIFIC },
    });
    created.push(user.id);
    const account = await client.account.create({
      data: { userId: user.id, source: "csv", name: "Checking", type: "depository" },
    });
    const row = (
      date: string,
      description: string,
      amountCents: number,
      pfc = "BANK_FEES_OVERDRAFT_FEES",
    ) =>
      client.transaction.create({
        data: {
          userId: user.id,
          accountId: account.id,
          source: "csv",
          date: new Date(`${date}T00:00:00Z`),
          description,
          amountCents,
          pfcPrimary: pfc.startsWith("BANK_FEES") ? "BANK_FEES" : "ENTERTAINMENT",
          pfcDetailed: pfc,
        },
      });
    return { userId: user.id, accountId: account.id, row };
  }

  // ---- the cancel sheet ----------------------------------------------------------------------------
  async function cancelPerson(doneInstant: string, lastChargeBack: number, syncedAt?: Date) {
    const p = await newPerson();
    const doneAt = new Date(doneInstant);
    const local = localDate(doneAt, PACIFIC);
    const charges = monthly(8, 1549, { ...NETFLIX, accountId: CARD.id }).map((t) => ({
      ...t,
      plaidTransactionId: `plaid_${t.id}`,
    }));
    const found = detect(
      input({
        transactions: charges,
        recurringStreams: [
          plaidStream({ transactionIds: charges.map((t) => t.plaidTransactionId!) }),
        ],
      }),
    ).find((c) => c.type === "subscription_review")!;
    for (const back of [0, 30, 60, 90]) {
      await p.row(
        addDays(local, -(lastChargeBack + back)),
        "NETFLIX.COM NETFLIX.COM CA",
        1549,
        "ENTERTAINMENT_TV_AND_MOVIES",
      );
    }
    if (syncedAt) {
      // A linked bank whose last sync is the only thing that says how far the statements reach.
      const item = await client.plaidItem.create({
        data: {
          userId: p.userId,
          plaidItemId: `item-${crypto.randomUUID()}`,
          accessTokenEncrypted: "x",
          institutionName: "Test Bank",
          lastSyncedAt: syncedAt,
        },
      });
      await client.account.update({ where: { id: p.accountId }, data: { itemId: item.id } });
    }
    const finding = await client.finding.create({
      data: {
        userId: p.userId,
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
    const decided = await recordDecision(
      p.userId,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client, now: new Date(doneAt.getTime() - 3_600_000) },
    );
    await markDiyDone(p.userId, decided.decisionId, { client, now: doneAt });
    return { ...p, findingId: finding.id, local };
  }
  const status = async (p: { userId: string; findingId: string }) =>
    (
      await client.suggestionOutcome.findFirst({
        where: { userId: p.userId, suggestionKey: `finding:${p.findingId}` },
      })
    )?.status;

  describe("one clock: the sheet and the nightly check say the same at 3pm and at 7pm Pacific", () => {
    // The last charge Nov 5, the next due Dec 5, the grace days make Dec 12 the last day it is "too
    // early"; a bank that synced at 6:30pm on that evening is a UTC date a day ahead of the person's.
    const CASES = [
      {
        day: "Dec 12",
        three: "2026-12-12T23:00:00Z",
        seven: "2026-12-13T03:00:00Z",
        sync: "2026-12-13T02:30:00Z",
        early: true,
      },
      {
        day: "Dec 13",
        three: "2026-12-13T23:00:00Z",
        seven: "2026-12-14T03:00:00Z",
        sync: "2026-12-14T02:30:00Z",
        early: false,
      },
    ];
    for (const c of CASES) {
      it(`${c.day}: too-early is the same line and the same row at both times, and 'none since' is, too`, async () => {
        const lines: string[] = [];
        const statuses: (string | undefined)[] = [];
        for (const instant of [c.three, c.seven]) {
          const p = await cancelPerson("2026-11-06T20:00:00Z", 1, new Date(c.sync));
          // The last charge was on Nov 5 (done on the 6th, charged the day before).
          const now = new Date(instant);
          await verifyOutcomes(p.userId, { client, now });
          const view = await loadView(p.userId, CANCEL, p.findingId, { client, now });
          lines.push(view!.check!.line);
          statuses.push(await status(p));
        }
        expect(lines[0]).toBe(lines[1]);
        expect(statuses[0]).toBe(statuses[1]);
        if (c.early) {
          expect(statuses[0]).toBe("open");
          expect(lines[0]).toMatch(/^Too early to tell\./);
        } else {
          expect(statuses[0]).toBe("confirmed");
          // The row is decided: the sheet says what the row says, with its day.
          expect(lines[0]).toMatch(
            /^No charge from Netflix since Nov 6, 2026\. Checked on Dec 1[34], 2026: /,
          );
        }
      });
    }

    it("the statements reach the person's own day: a sync at 6:30pm Dec 1 reads 'Dec 1', not 'Dec 2'", async () => {
      const p = await cancelPerson("2026-11-20T20:00:00Z", 1, new Date("2026-12-02T02:30:00Z"));
      const now = new Date("2026-12-02T03:00:00Z");
      const view = await loadView(p.userId, CANCEL, p.findingId, { client, now });
      expect(view!.check!.line).toContain("Your statements reach Dec 1, 2026");
      expect(view!.check!.line).not.toContain("reach Dec 2, 2026");
    });
  });

  // ---- the fee sheet -------------------------------------------------------------------------------
  async function feePerson(opts: {
    fees: string[];
    creditsBeforeScan?: [string, number][];
    creditsAfterScan?: [string, number][];
    sentInstant?: string;
    markSent?: boolean;
  }) {
    const p = await newPerson();
    const sentAt = new Date(opts.sentInstant ?? "2026-12-02T20:00:00Z");
    for (const date of opts.fees) await p.row(date, "OVERDRAFT FEE", 3400);
    for (const [date, cents] of opts.creditsBeforeScan ?? [])
      await p.row(date, "OVERDRAFT FEE REFUND", -cents);
    await p.row(addDays(isoDay(sentAt), -1), "CORNER GROCER 42", 2500, "FOOD_AND_DRINK_GROCERIES");
    const read = await client.transaction.findMany({ where: { userId: p.userId } });
    const found = detect(
      input({
        asOf: isoDay(sentAt),
        accounts: [{ ...CHECKING, id: p.accountId }],
        transactions: read.map((t) =>
          tx({
            id: t.id,
            accountId: p.accountId,
            date: isoDay(t.date),
            amountCents: t.amountCents,
            description: t.description,
            pfcPrimary: t.pfcPrimary,
            pfcDetailed: t.pfcDetailed,
          }),
        ),
      }),
    ).find((c) => c.type === "bank_fees")!;
    const finding = await client.finding.create({
      data: {
        userId: p.userId,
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
    // The bank's credits that came after the scan: not in the finding's evidence.
    for (const [date, cents] of opts.creditsAfterScan ?? [])
      await p.row(date, "OVERDRAFT FEE REFUND", -cents);
    const decided = await recordDecision(
      p.userId,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client, now: new Date(sentAt.getTime() - 3_600_000) },
    );
    if (opts.markSent !== false)
      await markDiyDone(p.userId, decided.decisionId, { client, now: sentAt });
    return { ...p, findingId: finding.id, decisionId: decided.decisionId, sentAt };
  }
  const refundRow = (p: { userId: string; findingId: string }) =>
    client.suggestionOutcome.findFirst({
      where: { userId: p.userId, suggestionKey: feeRefundKey(p.findingId) },
    });

  describe("one clock for the fee sheet across a month end: the 60-day end", () => {
    // Sent Dec 2: the watch looks until Jan 31; Feb 1 is the first day it is over. 7pm Pacific on Jan 31 is
    // already Feb 1 in UTC.
    const PAIRS = [
      { day: "Jan 31", three: "2027-01-31T23:00:00Z", seven: "2027-02-01T03:00:00Z", over: false },
      { day: "Feb 1", three: "2027-02-01T23:00:00Z", seven: "2027-02-02T03:00:00Z", over: true },
    ];
    for (const c of PAIRS) {
      it(`${c.day}: the same line and the same row at 3pm and 7pm`, async () => {
        const lines: string[] = [];
        const statuses: (string | undefined)[] = [];
        for (const instant of [c.three, c.seven]) {
          const p = await feePerson({ fees: ["2026-11-10", "2026-11-20"] });
          const day = localDate(new Date(instant), PACIFIC);
          // Statements that reach the day (so "not seen" can be said).
          await p.row(day, "CORNER GROCER 43", 900, "FOOD_AND_DRINK_GROCERIES");
          const now = new Date(instant);
          await verifyOutcomes(p.userId, { client, now });
          const view = await loadView(p.userId, FEES, p.findingId, { client, now });
          lines.push(view!.check!.line);
          statuses.push((await refundRow(p))?.status);
        }
        expect(lines[0]).toBe(lines[1]);
        expect(statuses[0]).toBe(statuses[1]);
        expect(statuses[0]).toBe(c.over ? "not_seen" : "open");
        expect(lines[0]).toMatch(
          c.over
            ? /^No credit set against these fees appeared in the 60 days after Dec 2, 2026\./
            : /^No credit set against these fees has appeared on this account since Dec 2, 2026; credits are looked for until Jan 31, 2027\./,
        );
      });
    }
  });

  describe("no estimate for a request sent: no total, anywhere, grows by what the message asked for", () => {
    it("at 'I sent it', and while the credit counts, every figure that adds up is unchanged except by the credit", async () => {
      const p = await feePerson({
        fees: ["2026-11-10", "2026-11-20", "2026-11-25"],
        markSent: false,
      });
      const totals = async (now: Date) => {
        const ledger = await savingsLedger(p.userId, { client, now });
        const record = await savingsRecord(p.userId, { client, now });
        const all = await verifiedSavings(p.userId, { client, now });
        return {
          estimates: ledger.doneCents + ledger.saidYesCents + ledger.estimatedCents,
          saved: ledger.savedCents,
          savedToDate: await savedToDate(p.userId, { client }),
          recordExpected: record.expectedCents,
          proofExpected: all.expectedCents,
        };
      };
      const before = await totals(p.sentAt);
      await markDiyDone(p.userId, p.decisionId, { client, now: p.sentAt });
      const sent = await totals(p.sentAt);
      expect(sent).toEqual(before);
      const entry = (await savingsLedger(p.userId, { client })).entries.find(
        (e) => e.key === feeRefundKey(p.findingId),
      );
      expect(entry).toMatchObject({ cents: 0, sent: true });
      // A credit counts: only the saved figure grows, by exactly the credit; no estimate shrinks, since none grew.
      await p.row("2026-12-05", "OVERDRAFT FEE REFUND", -3400);
      const now = new Date("2026-12-08T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      const after = await totals(now);
      expect(after.saved).toBe(before.saved + 3400);
      expect(after.savedToDate).toBe(before.savedToDate + 3400);
      expect(after.estimates).toBe(before.estimates);
      expect(after.recordExpected).toBe(before.recordExpected);
      expect(after.proofExpected).toBe(before.proofExpected);
    });
  });

  describe("backfill: a bank-fees request marked sent before the watch existed", () => {
    it("gets its watch once, from the day it was marked; a fee dated later is not on it; a credit after still counts", async () => {
      // Marked sent Dec 2; the finding was rescanned after, and a fee dated Dec 6 is in its evidence.
      const p = await feePerson({
        fees: ["2026-11-10", "2026-11-20", "2026-12-06"],
        markSent: false,
        sentInstant: "2026-12-09T20:00:00Z",
      });
      await client.decision.update({
        where: { id: p.decisionId },
        data: {
          diyDoneAt: new Date("2026-12-02T20:00:00Z"),
          createdAt: new Date("2026-12-02T19:00:00Z"),
        },
      });
      expect(await refundRow(p)).toBeNull();
      await p.row("2026-12-04", "OVERDRAFT FEE REFUND", -3400);
      const now = new Date("2026-12-10T20:00:00Z");
      const first = await backfillFeeRefundWatches(p.userId, { client, now });
      expect(first).toMatchObject({
        created: 1,
        alreadyHad: 0,
        skippedNoFees: 0,
        skippedOverlap: 0,
      });
      const row = await refundRow(p);
      expect(row?.doneAt).toEqual(new Date("2026-12-02T20:00:00Z"));
      expect(row?.expectedCents).toBe(6800);
      expect((row?.watch as { feeTxIds: string[] }).feeTxIds).toHaveLength(2);
      // Once: a second run writes nothing.
      expect(await backfillFeeRefundWatches(p.userId, { client, now })).toMatchObject({
        created: 0,
        alreadyHad: 1,
      });
      expect(await client.suggestionOutcome.count({ where: { userId: p.userId } })).toBe(1);
      // The credit of Dec 4, after the day it was marked, counts.
      await verifyOutcomes(p.userId, { client, now });
      expect(await refundRow(p)).toMatchObject({ status: "partial", confirmedCents: 3400 });
    });

    it("skips, and counts, a finding that lists no fees, and a message marked sent long ago", async () => {
      const gone = await newPerson();
      const finding = await client.finding.create({
        data: {
          userId: gone.userId,
          type: "bank_fees",
          key: `account:none-${crypto.randomUUID()}`,
          title: "Fees",
          annualSavingsCents: 1000,
          amountCents: 1000,
          confidence: "high",
          evidence: {},
        },
      });
      await client.decision.create({
        data: {
          userId: gone.userId,
          findingId: finding.id,
          choice: "diy",
          cardSnapshot: { actionType: "recover_bank_fees" },
          diyDoneAt: new Date("2026-12-02T20:00:00Z"),
        },
      });
      expect(
        await backfillFeeRefundWatches(gone.userId, {
          client,
          now: new Date("2026-12-10T20:00:00Z"),
        }),
      ).toMatchObject({ created: 0, skippedNoFees: 1 });
      // Long ago: twice the window and more.
      const old = await feePerson({
        fees: ["2026-01-10", "2026-01-20"],
        markSent: false,
        sentInstant: "2026-02-01T20:00:00Z",
      });
      await client.decision.update({
        where: { id: old.decisionId },
        data: { diyDoneAt: new Date("2026-02-01T20:00:00Z") },
      });
      expect(
        await backfillFeeRefundWatches(old.userId, {
          client,
          now: new Date("2026-12-10T20:00:00Z"),
        }),
      ).toMatchObject({ created: 0, skippedNoFees: 0 });
      expect(await refundRow(old)).toBeNull();
    });

    it("a person with no bank-fee request is not touched", async () => {
      const p = await newPerson();
      expect(await backfillFeeRefundWatches(p.userId, { client })).toEqual({
        created: 0,
        alreadyHad: 0,
        skippedNoFees: 0,
        skippedOverlap: 0,
      });
    });

    // A message marked sent Dec 2, the bank's credit on Dec 4, a scan on Dec 5 that rewrote the finding's
    // evidence, the backfill on Dec 10: the first nightly run after the deploy for someone marked in the last
    // weeks. The refund that already arrived must still be found and counted, to the cent, once.
    const afterScan = async (credit: number) => {
      const p = await feePerson({
        fees: ["2026-11-10", "2026-11-20"],
        markSent: false,
        sentInstant: "2026-12-09T20:00:00Z",
      });
      await client.decision.update({
        where: { id: p.decisionId },
        data: {
          diyDoneAt: new Date("2026-12-02T20:00:00Z"),
          createdAt: new Date("2026-12-02T19:00:00Z"),
        },
      });
      const finding = await client.finding.findUniqueOrThrow({ where: { id: p.findingId } });
      const evidence = finding.evidence as { transactions: { id: string }[] } & Record<
        string,
        unknown
      >;
      await p.row("2026-12-04", "OVERDRAFT FEE REFUND", -credit);
      const credited = await client.transaction.findFirstOrThrow({
        where: { userId: p.userId, amountCents: -credit },
      });
      // The scan of Dec 5: a fee given back whole is gone from the evidence; a part-credited one shows at
      // its full amount with the credit as a row of its own (what the fee card's evidence keeps).
      const rewritten =
        credit === 3400
          ? { ...evidence, transactions: evidence.transactions.slice(1), totalCents: 3400 }
          : {
              ...evidence,
              transactions: [
                ...evidence.transactions,
                {
                  id: credited.id,
                  date: "2026-12-04",
                  amountCents: -credit,
                  description: "OVERDRAFT FEE REFUND",
                  category: "BANK_FEES_OVERDRAFT_FEES",
                },
              ],
            };
      await client.finding.update({
        where: { id: p.findingId },
        data: { evidence: rewritten as unknown as Prisma.InputJsonObject },
      });
      return p;
    };
    it.each([
      ["a whole credit (the scan dropped the fee)", 3400],
      ["a part credit (the scan shows the fee at what is left)", 1000],
    ])("%s: found, counted to the cent, once", async (_name, credit) => {
      const p = await afterScan(credit);
      const now = new Date("2026-12-10T20:00:00Z");
      const first = await backfillFeeRefundWatches(p.userId, { client, now });
      expect(first).toMatchObject({ created: 1, skippedNoFees: 0 });
      const row = await refundRow(p);
      // The fees the request listed THAT DAY: both, at their full amounts.
      expect(row?.expectedCents).toBe(6800);
      expect((row?.watch as { feeTxIds: string[] }).feeTxIds).toHaveLength(2);
      await verifyOutcomes(p.userId, { client, now });
      await verifyOutcomes(p.userId, { client, now });
      expect(await refundRow(p)).toMatchObject({ status: "partial", confirmedCents: credit });
      expect(await savedToDate(p.userId, { client })).toBe(credit);
      // Run twice: one row.
      expect(await backfillFeeRefundWatches(p.userId, { client, now })).toMatchObject({
        created: 0,
        alreadyHad: 1,
      });
      expect(await client.suggestionOutcome.count({ where: { userId: p.userId } })).toBe(1);
    });

    it("two workers at once write one row, and neither throws", async () => {
      const p = await afterScan(3400);
      const now = new Date("2026-12-10T20:00:00Z");
      const both = await Promise.all([
        backfillFeeRefundWatches(p.userId, { client, now }),
        backfillFeeRefundWatches(p.userId, { client, now }),
      ]);
      expect(both.reduce((n, c) => n + c.created, 0)).toBe(1);
      expect(await client.suggestionOutcome.count({ where: { userId: p.userId } })).toBe(1);
    });
  });

  describe("held: the sheet says what was saved", () => {
    it("$68.00 listed, a $34.00 credit, then a second the held run is the first to see: sheet, saved and ledger agree at every step", async () => {
      const p = await feePerson({ fees: ["2026-11-10", "2026-11-20"] });
      const figures = async (now: Date) => {
        const view = await loadView(p.userId, FEES, p.findingId, { client, now });
        const ledger = await savingsLedger(p.userId, { client, now });
        const entry = ledger.entries.find((e) => e.key === feeRefundKey(p.findingId));
        const line = view!.check!.line;
        return {
          line,
          sheet: /In all \$([\d,.]+) of/.exec(line)?.[1] ?? null,
          saved: await savedToDate(p.userId, { client }),
          ledgerCents: entry?.cents ?? null,
          ledgerSaved: ledger.savedCents,
        };
      };
      await p.row("2026-12-04", "OVERDRAFT FEE REFUND", -3400);
      const first = new Date("2026-12-06T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now: first });
      let f = await figures(first);
      expect(f.sheet).toBe("34.00");
      expect(f.saved).toBe(3400);
      expect(f.ledgerCents).toBe(3400);
      // A second credit; no run sees it before the held run (the app was not opened for months).
      await p.row("2026-12-20", "OVERDRAFT FEE REFUND", -3400);
      await p.row("2027-03-09", "CORNER GROCER 44", 900, "FOOD_AND_DRINK_GROCERIES");
      const held = new Date("2027-03-10T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now: held });
      const row = await refundRow(p);
      expect(row?.heldAt).not.toBeNull();
      expect(row?.confirmedCents).toBe(6800);
      // The credits that make the amount are the row's evidence.
      expect(row?.evidenceTxIds).toHaveLength(2);
      f = await figures(held);
      expect(f.sheet).toBe("68.00");
      expect(f.saved).toBe(6800);
      expect(f.ledgerCents).toBe(6800);
      expect(f.line).toContain("In all $68.00 of the $68.00 the message listed.");
      expect(f.line).toContain("Held on Mar 10, 2027");
    });

    it("a credit whose amount changed on a re-sync cannot make the line disagree with the saved figure", async () => {
      const p = await feePerson({ fees: ["2026-11-10", "2026-11-20"] });
      await p.row("2026-12-04", "OVERDRAFT FEE REFUND", -3400);
      const now = new Date("2026-12-06T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      await client.transaction.updateMany({
        where: { userId: p.userId, description: "OVERDRAFT FEE REFUND" },
        data: { amountCents: -1700 },
      });
      const view = await loadView(p.userId, FEES, p.findingId, { client, now });
      // The row says $34.00; the one credit now reads $17.00: the sheet says the row's figure alone.
      expect(view!.check!.line).toBe("$34.00 came back in all, of the $68.00 the message listed.");
      expect(await savedToDate(p.userId, { client })).toBe(3400);
    });
  });

  describe("the ledger's days are the person's own", () => {
    it("a row verified at 7pm Pacific Dec 13 reads Dec 13 on /saved, as on the sheet", async () => {
      const p = await feePerson({ fees: ["2026-11-10", "2026-11-20"] });
      await p.row("2026-12-04", "OVERDRAFT FEE REFUND", -3400);
      await verifyOutcomes(p.userId, { client, now: new Date("2026-12-14T03:00:00Z") });
      const record = await savingsRecord(p.userId, {
        client,
        now: new Date("2026-12-14T03:00:00Z"),
      });
      expect(record.confirmed[0].verifiedOn).toBe("2026-12-13");
    });
  });

  describe("coverage east of UTC is never a day ahead of the bank", () => {
    it("a person in Tokyo with a bank synced 17:00 UTC Dec 12 reads Dec 12, not Dec 13; Pacific reads the person's day", async () => {
      for (const [tz, synced, expected] of [
        ["Asia/Tokyo", "2026-12-12T17:00:00Z", "2026-12-12"],
        [PACIFIC, "2026-12-13T02:30:00Z", "2026-12-12"],
      ] as const) {
        const p = await newPerson();
        await client.user.update({ where: { id: p.userId }, data: { timezone: tz } });
        const item = await client.plaidItem.create({
          data: {
            userId: p.userId,
            plaidItemId: `item-${crypto.randomUUID()}`,
            accessTokenEncrypted: "x",
            institutionName: "Test Bank",
            lastSyncedAt: new Date(synced),
          },
        });
        await client.account.update({ where: { id: p.accountId }, data: { itemId: item.id } });
        const coverage = await statementCoverage(
          p.userId,
          { transactions: [] },
          { client, now: new Date("2026-12-14T12:00:00Z") },
        );
        expect(coverage[p.accountId]).toBe(expected);
      }
    });
  });

  describe("never ask the bank about a fee it already credited", () => {
    // The walker's shape: an April overdraft fee the bank credited in April, a later fee, and a credit
    // that landed AFTER the finding was scanned (so the finding's evidence still lists the April fee).
    const APRIL = "2026-04-16";
    const SHAPE = {
      fees: [APRIL, "2026-11-20"],
      creditsAfterScan: [["2026-04-19", 3400]] as [string, number][],
    };

    it("the finding's own evidence lists both fees (the stale shape), and the sheet drops the credited one", async () => {
      const p = await feePerson({ ...SHAPE, markSent: false });
      const finding = await client.finding.findUniqueOrThrow({ where: { id: p.findingId } });
      expect((finding.evidence as { transactions: unknown[] }).transactions).toHaveLength(2);
      const view = await loadView(p.userId, FEES, p.findingId, { client, now: p.sentAt });
      const text = view!.sheet.text;
      expect(text).toContain("Nov 20, 2026: $34.00");
      expect(text).not.toContain("Apr 16, 2026");
      expect(text).toContain("The total of these is $34.00.");
    });

    it("the watch lists only the fee still owing, with the message's own total", async () => {
      const p = await feePerson({ ...SHAPE, markSent: false });
      const watch = await feeRefundWatchOf(p.userId, p.findingId, { client });
      expect(watch?.expectedCents).toBe(3400);
      expect((watch?.watch as { feeTxIds: string[] }).feeTxIds).toHaveLength(1);
    });

    it("with no credit, both fees are listed as before", async () => {
      const p = await feePerson({ fees: SHAPE.fees, markSent: false });
      const view = await loadView(p.userId, FEES, p.findingId, { client, now: p.sentAt });
      expect(view!.sheet.text).toContain("Apr 16, 2026: $34.00");
      expect(view!.sheet.text).toContain("The total of these is $68.00.");
    });

    it("a credit in the finding's own evidence (scanned after it came) is netted the same way", async () => {
      const p = await feePerson({
        fees: SHAPE.fees,
        creditsBeforeScan: [["2026-04-19", 3400]],
        markSent: false,
      });
      const view = await loadView(p.userId, FEES, p.findingId, { client, now: p.sentAt });
      expect(view!.sheet.text).not.toContain("Apr 16, 2026");
      expect(view!.sheet.text).toContain("The total of these is $34.00.");
    });

    it("a part credit leaves the rest listed, at what is left", async () => {
      const p = await feePerson({
        fees: SHAPE.fees,
        creditsAfterScan: [["2026-04-19", 1000]],
        markSent: false,
      });
      const view = await loadView(p.userId, FEES, p.findingId, { client, now: p.sentAt });
      expect(view!.sheet.text).toContain("Apr 16, 2026: $24.00");
      expect(view!.sheet.text).toContain("The total of these is $58.00.");
    });
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { CHECKING, input, tx } from "@/detection/__fixtures__/build";
import { detect } from "@/detection/detect";
import { WATCH_DAYS } from "@/config/outcomes";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { addDays, isoDay } from "@/lib/dates";
import { markDiyDone, recordDecision } from "@/lib/decisions";
import { savingsLedger } from "@/lib/ledger";
import { savedItems, savedToDate } from "@/lib/membership/service";
import { feeRefundKey, recordFeeRefundWatch, verifyOutcomes } from "@/lib/outcomes";
import { feeRefundWatchOf } from "@/lib/prefill/fee-watch";
import { loadView } from "@/lib/prefill/view";
import { localDate } from "@/lib/today";
import { logAudit } from "@/lib/audit";

// The fee refund watch against a real Postgres: "I sent it" on a bank-fees sheet, a credit arriving,
// and the window ending, with the ledger total and saved-to-date at each point. The finding is the
// detector's own output for three $34.00 overdraft fees read back from the database, so the watch's
// fee ids are the real rows'. The sweep sends at 3pm and 7pm Pacific across month and year ends.

const url = process.env.TEST_DATABASE_URL;
const ENTRY = "fee-refund-request";
const PACIFIC = "America/Los_Angeles";
const TOTAL = 10_200;

const INSTANTS = [
  "2026-11-01T02:30:00Z", // 7:30pm Oct 31 PDT
  "2026-11-30T23:00:00Z", // 3pm Nov 30 PST
  "2026-12-01T03:30:00Z", // 7:30pm Nov 30 PST
  "2026-12-31T23:00:00Z", // 3pm Dec 31 PST
  "2027-01-01T03:30:00Z", // 7:30pm Dec 31 PST
  "2028-02-29T23:30:00Z", // 3:30pm Feb 29 PST
].map((iso) => ({ iso, local: localDate(new Date(iso), PACIFIC), utc: isoDay(new Date(iso)) }));

describe.runIf(url)("the fee refund watch", { timeout: 180_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  // A real account with three $34.00 overdraft fees before the day the message is sent.
  async function sentAt(sentInstant: string, feeBacks: number[] = [34, 20, 10]) {
    const sentAt = new Date(sentInstant);
    const local = localDate(sentAt, PACIFIC);
    const user = await client.user.create({
      data: { email: `fee-refund-${crypto.randomUUID()}@example.com`, timezone: PACIFIC },
    });
    created.push(user.id);
    const account = await client.account.create({
      data: { userId: user.id, source: "csv", name: "Checking", type: "depository" },
    });
    const row = (accountId: string, date: string, description: string, amountCents: number) =>
      client.transaction.create({
        data: {
          userId: user.id,
          accountId,
          source: "csv",
          date: new Date(`${date}T00:00:00Z`),
          description,
          amountCents,
          pfcPrimary: description.includes("GROCER") ? "FOOD_AND_DRINK" : "BANK_FEES",
          pfcDetailed: description.includes("GROCER")
            ? "FOOD_AND_DRINK_GROCERIES"
            : "BANK_FEES_OVERDRAFT_FEES",
        },
      });
    const fees = [];
    for (const back of feeBacks) {
      fees.push(await row(account.id, addDays(local, -back), "OVERDRAFT FEE", 3400));
    }
    // A later line so the statements reach before the day it was sent.
    await row(account.id, addDays(local, -1), "CORNER GROCER 42", 2500);
    const read = await client.transaction.findMany({ where: { userId: user.id } });
    const found = detect(
      input({
        asOf: local,
        accounts: [{ ...CHECKING, id: account.id }],
        transactions: read.map((t) =>
          tx({
            id: t.id,
            accountId: account.id,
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
    const decided = await recordDecision(
      user.id,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      // The yes is an hour before the message is sent.
      { client, now: new Date(sentAt.getTime() - 3_600_000) },
    );
    const before = {
      saved: await savedToDate(user.id, { client }),
      ledger: await savingsLedger(user.id, { client }),
    };
    vi.mocked(logAudit).mockClear();
    await markDiyDone(user.id, decided.decisionId, { client, now: sentAt });
    return {
      userId: user.id,
      findingId: finding.id,
      decisionId: decided.decisionId,
      accountId: account.id,
      local,
      row,
      fees,
      before,
    };
  }
  const refundRow = (p: { userId: string; findingId: string }) =>
    client.suggestionOutcome.findFirst({
      where: { userId: p.userId, suggestionKey: feeRefundKey(p.findingId) },
    });

  it("at 'I sent it': one open row for the fees listed, nothing counted, the sheet says nothing came yet", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    const rows = await client.suggestionOutcome.findMany({ where: { userId: p.userId } });
    // The only record written is the watch's own row.
    expect(rows.map((r) => r.suggestionKey)).toEqual([feeRefundKey(p.findingId)]);
    expect(rows[0]).toMatchObject({
      status: "open",
      expectedCents: TOTAL,
      doneAt: new Date("2026-12-02T20:00:00Z"),
      confirmedCents: null,
    });
    const watch = rows[0].watch as { kind: string; accountId: string; feeTxIds: string[] };
    expect(watch).toMatchObject({ kind: "fee_refund", accountId: p.accountId });
    expect(watch.feeTxIds.sort()).toEqual(p.fees.map((f) => f.id).sort());
    // What else is written, as before: the decision's day, the finding done, the audit line.
    expect(
      (await client.decision.findUniqueOrThrow({ where: { id: p.decisionId } })).diyDoneAt,
    ).not.toBeNull();
    expect(
      vi
        .mocked(logAudit)
        .mock.calls.map((c) => c[1])
        .sort(),
    ).toEqual(["diy_done", "saving_state_changed"]);
    // Counted: nothing. The ledger shows it as Done, apart.
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
    const ledger = await savingsLedger(p.userId, { client });
    expect(ledger.savedCents).toBe(p.before.ledger.savedCents);
    expect(ledger.heldCents).toBe(p.before.ledger.heldCents);
    // A request sent adds no amount to any total: no figure, listed as sent.
    expect(ledger.doneCents).toBe(p.before.ledger.doneCents);
    expect(ledger.entries.find((e) => e.key === feeRefundKey(p.findingId))).toMatchObject({
      cents: 0,
      sent: true,
    });
    // The nightly check with no credit changes nothing.
    await verifyOutcomes(p.userId, { client, now: new Date("2026-12-05T20:00:00Z") });
    expect((await refundRow(p))?.status).toBe("open");
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
    const view = await loadView(p.userId, ENTRY, p.findingId, {
      client,
      now: new Date("2026-12-05T20:00:00Z"),
    });
    expect(view?.doneWord).toBe("sent");
    expect(view?.check?.line).toMatch(
      /^No credit set against these fees has appeared on this account since Dec 2, 2026; credits are looked for until Jan 31, 2027\./,
    );
    // Reading the sheet writes nothing.
    expect(await client.suggestionOutcome.count({ where: { userId: p.userId } })).toBe(1);
  });

  it("when a credit arrives: that amount, to the cent, once, in saved-to-date and the ledger", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    await p.row(p.accountId, "2026-12-04", "OVERDRAFT FEE REFUND", -3400);
    const now = new Date("2026-12-06T20:00:00Z");
    await verifyOutcomes(p.userId, { client, now });
    const first = await refundRow(p);
    expect(first).toMatchObject({ status: "partial", confirmedCents: 3400, yearly: false });
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 3400);
    const items = await savedItems(p.userId, { client });
    expect(items.filter((i) => i.kind === "refund")).toEqual([
      expect.objectContaining({ cents: 3400, yearly: false }),
    ]);
    const ledger = await savingsLedger(p.userId, { client });
    expect(ledger.savedCents).toBe(p.before.ledger.savedCents + 3400);
    expect(ledger.doneCents).toBe(p.before.ledger.doneCents);
    // Run again, and again: once.
    await verifyOutcomes(p.userId, { client, now });
    await verifyOutcomes(p.userId, { client, now: new Date("2026-12-07T20:00:00Z") });
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 3400);
    expect((await savingsLedger(p.userId, { client })).savedCents).toBe(
      p.before.ledger.savedCents + 3400,
    );
    // The sheet says which fee, when, and only then the amount.
    const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
    expect(view?.check?.line).toBe(
      "$34.00 came back on Dec 4, 2026, set against the overdraft fee of $34.00 from Oct 29, 2026. In all $34.00 of the $102.00 the message listed.",
    );
    // The rest of the fees come back: confirmed at all of it, still counted once.
    await p.row(p.accountId, "2026-12-05", "OVERDRAFT FEE REFUND", -3400);
    await p.row(p.accountId, "2026-12-06", "OVERDRAFT FEE REFUND", -3400);
    await verifyOutcomes(p.userId, { client, now });
    expect(await refundRow(p)).toMatchObject({ status: "confirmed", confirmedCents: TOTAL });
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + TOTAL);
    await verifyOutcomes(p.userId, { client, now });
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + TOTAL);
  });

  it("when the window ends with no credit: not seen, said as a fact, nothing counted", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    const now = new Date(`${addDays("2026-12-02", WATCH_DAYS.fee_refund + 3)}T20:00:00Z`);
    // Statements that reach past the window.
    await p.row(
      p.accountId,
      addDays("2026-12-02", WATCH_DAYS.fee_refund + 2),
      "CORNER GROCER",
      900,
    );
    await verifyOutcomes(p.userId, { client, now });
    expect((await refundRow(p))?.status).toBe("not_seen");
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
    const ledger = await savingsLedger(p.userId, { client });
    expect(ledger.savedCents).toBe(p.before.ledger.savedCents);
    expect(ledger.doneCents).toBe(p.before.ledger.doneCents);
    const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
    expect(view?.check?.line).toMatch(
      /^No credit set against these fees appeared in the 60 days after Dec 2, 2026\./,
    );
  });

  it("a missing watch is repaired by the next tap, from the day it was first marked, and only once", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    // The watch's write failed after the day was kept.
    await client.suggestionOutcome.deleteMany({ where: { userId: p.userId } });
    await markDiyDone(p.userId, p.decisionId, { client, now: new Date("2026-12-20T20:00:00Z") });
    await markDiyDone(p.userId, p.decisionId, { client, now: new Date("2026-12-21T20:00:00Z") });
    const rows = await client.suggestionOutcome.findMany({ where: { userId: p.userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].doneAt).toEqual(new Date("2026-12-02T20:00:00Z"));
    expect(rows[0].status).toBe("open");
  });

  it("held with what the credits come to in that run, not the amount at the last check", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    await p.row(p.accountId, "2026-12-04", "FEE REFUND", -3400);
    await verifyOutcomes(p.userId, { client, now: new Date("2026-12-06T20:00:00Z") });
    expect(await refundRow(p)).toMatchObject({ status: "partial", confirmedCents: 3400 });
    // Another credit, seen in the same run that holds it (HELD_DAYS later, statements reach it).
    await p.row(p.accountId, "2026-12-10", "FEE REFUND", -3400);
    await p.row(p.accountId, "2027-03-09", "CORNER GROCER 42", 900);
    await verifyOutcomes(p.userId, { client, now: new Date("2027-03-10T20:00:00Z") });
    const held = await refundRow(p);
    expect(held?.heldAt).not.toBeNull();
    expect(held?.confirmedCents).toBe(6800);
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 6800);
  });

  it("an older open fee the message left out takes the credit first: the sheet does not count it for a listed fee", async () => {
    // Thirteen fees: the message lists the twelve most recent, the oldest is left out.
    const back = Array.from({ length: 13 }, (_, i) => 44 - i);
    const p = await sentAt("2026-12-02T20:00:00Z", back);
    const row = await refundRow(p);
    expect((row?.watch as { feeTxIds: string[] }).feeTxIds).toHaveLength(12);
    await p.row(p.accountId, "2026-12-02", "FEE REFUND", -3400);
    const now = new Date("2026-12-06T20:00:00Z");
    await verifyOutcomes(p.userId, { client, now });
    expect((await refundRow(p))?.status).toBe("open");
    const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
    expect(view?.check?.line).toMatch(/^No credit set against these fees has appeared/);
  });

  it("MUST 1: a credit the bank takes back before the held run: not Held, it lapses, and the amount leaves saved-to-date and the ledger", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    await p.row(p.accountId, "2026-12-04", "FEE REFUND", -3400);
    await verifyOutcomes(p.userId, { client, now: new Date("2026-12-06T20:00:00Z") });
    expect(await refundRow(p)).toMatchObject({ status: "partial", confirmedCents: 3400 });
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 3400);
    const counted = await savingsLedger(p.userId, { client });
    expect(counted.savedCents).toBe(p.before.ledger.savedCents + 3400);
    // The bank takes it back: the credit is gone from the statements, which still reach past the held day.
    await client.transaction.deleteMany({
      where: { userId: p.userId, description: "FEE REFUND" },
    });
    await p.row(p.accountId, "2027-03-09", "CORNER GROCER 42", 900);
    await verifyOutcomes(p.userId, { client, now: new Date("2027-03-10T20:00:00Z") });
    const row = await refundRow(p);
    expect(row?.status).toBe("lapsed");
    expect(row?.heldAt).toBeNull();
    expect(row?.heldProof).toBe(
      "The credit is no longer in your statements: they show $0.00 set against these fees, where $34.00 was counted.",
    );
    // The amount left saved-to-date and the headline.
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
    const after = await savingsLedger(p.userId, { client });
    expect(after.savedCents).toBe(p.before.ledger.savedCents);
    expect(after.heldCents).toBe(p.before.ledger.heldCents);
    // The sheet says so apart from what the statements show.
    const view = await loadView(p.userId, ENTRY, p.findingId, {
      client,
      now: new Date("2027-03-10T20:00:00Z"),
    });
    expect(view?.check?.line).toBe(
      "The credit is no longer in your statements: they show $0.00 set against these fees, where $34.00 was counted. It stopped counting on Mar 10, 2027.",
    );
  });

  it("after Held, a credit past the watch window is on neither the sheet nor the saved figure", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    await p.row(p.accountId, "2026-12-04", "FEE REFUND", -3400);
    await verifyOutcomes(p.userId, { client, now: new Date("2026-12-06T20:00:00Z") });
    await p.row(p.accountId, "2027-03-09", "CORNER GROCER 42", 900);
    await verifyOutcomes(p.userId, { client, now: new Date("2027-03-10T20:00:00Z") });
    expect((await refundRow(p))?.heldAt).not.toBeNull();
    expect((await refundRow(p))?.heldProof).toBe(
      "The credit was still in the statements through Mar 6.",
    );
    // A credit months after the 60 days is not this request's: the sheet and the figure agree.
    await p.row(p.accountId, "2027-03-11", "FEE REFUND", -3400);
    const now = new Date("2027-03-12T20:00:00Z");
    const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
    expect(view?.check?.line).toBe(
      "$34.00 came back on Dec 4, 2026, set against the overdraft fee of $34.00 from Oct 29, 2026. In all $34.00 of the $102.00 the message listed. Held on Mar 10, 2027: the credit was still there.",
    );
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 3400);
  });

  describe("MUST 2: fees older than the fee rules' 45 days, listed in a sent request", () => {
    it.each([[60], [120], [300]])(
      "a fee %i days old, a credit 3 days after sending: found, counted to the cent, once",
      async (age) => {
        const p = await sentAt("2026-12-02T20:00:00Z", [age, age + 20, age + 40]);
        const row = await refundRow(p);
        expect(row?.expectedCents).toBe(TOTAL);
        await p.row(p.accountId, "2026-12-05", "OVERDRAFT FEE REFUND", -3400);
        const now = new Date("2026-12-08T20:00:00Z");
        await verifyOutcomes(p.userId, { client, now });
        await verifyOutcomes(p.userId, { client, now });
        expect(await refundRow(p)).toMatchObject({ status: "partial", confirmedCents: 3400 });
        expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 3400);
        expect((await savingsLedger(p.userId, { client })).savedCents).toBe(
          p.before.ledger.savedCents + 3400,
        );
        const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
        expect(view?.check?.line).toMatch(
          /^\$34\.00 came back on Dec 5, 2026, set against the overdraft fee of \$34\.00 from /,
        );
      },
    );

    it("the same credit BEFORE the sent day is not counted, and the sheet does not say one came", async () => {
      const p = await sentAt("2026-12-02T20:00:00Z", [60, 80, 100]);
      await p.row(p.accountId, "2026-12-01", "OVERDRAFT FEE REFUND", -3400);
      const now = new Date("2026-12-08T20:00:00Z");
      await verifyOutcomes(p.userId, { client, now });
      expect((await refundRow(p))?.status).toBe("open");
      expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
      const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
      expect(view?.check?.line).toMatch(/^No credit set against these fees has appeared/);
    });

    it("a credit that fits an old listed fee and a newer unlisted one of the same size and kind is the newer fee's: not counted", async () => {
      // The message lists the old fee only (the newer one came after the yes).
      const p = await sentAt("2026-12-02T20:00:00Z", [120, 10]);
      const fees = await client.transaction.findMany({
        where: { userId: p.userId, amountCents: 3400 },
        orderBy: { date: "asc" },
      });
      const row = await refundRow(p);
      await client.suggestionOutcome.update({
        where: { id: row!.id },
        data: {
          watch: { kind: "fee_refund", accountId: p.accountId, feeTxIds: [fees[0].id] },
          expectedCents: 3400,
        },
      });
      await p.row(p.accountId, "2026-12-05", "OVERDRAFT FEE REFUND", -3400);
      await verifyOutcomes(p.userId, { client, now: new Date("2026-12-08T20:00:00Z") });
      expect((await refundRow(p))?.status).toBe("open");
      expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
    });
  });

  it("a fee dated after the yes was not in the message: a rescan's new fee is not put on the watch", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    const all = await feeRefundWatchOf(p.userId, p.findingId, { client });
    expect(all?.expectedCents).toBe(TOTAL);
    const early = await feeRefundWatchOf(p.userId, p.findingId, {
      client,
      listedBy: addDays(p.local, -15),
    });
    // Only the two fees dated on or before that day (34 and 20 days before): 6800.
    expect(early?.expectedCents).toBe(6800);
    expect(
      await feeRefundWatchOf(p.userId, p.findingId, { client, listedBy: addDays(p.local, -40) }),
    ).toBeNull();
  });

  it("one credit, one request: a second watch that shares a fee is not written", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    const mine = await refundRow(p);
    const other = await client.finding.create({
      data: {
        userId: p.userId,
        type: "bank_fees",
        key: `account:other-${crypto.randomUUID()}`,
        title: "Fees on another card",
        annualSavingsCents: 1000,
        amountCents: 1000,
        confidence: "high",
        evidence: {},
      },
    });
    await recordFeeRefundWatch(
      p.userId,
      other.id,
      { watch: mine!.watch as never, expectedCents: TOTAL },
      { client },
    );
    expect(
      await client.suggestionOutcome.count({
        where: { userId: p.userId, suggestionKey: feeRefundKey(other.id) },
      }),
    ).toBe(0);
  });

  it("an unrelated credit, one before the day it was sent, and one on another account count for nothing", async () => {
    const p = await sentAt("2026-12-02T20:00:00Z");
    const other = await client.account.create({
      data: { userId: p.userId, source: "csv", name: "Savings", type: "depository" },
    });
    await p.row(p.accountId, "2026-12-01", "OVERDRAFT FEE REFUND", -3400);
    await p.row(other.id, "2026-12-04", "OVERDRAFT FEE REFUND", -3400);
    await p.row(p.accountId, "2026-12-04", "ACH CREDIT SPEAKING FEE", -40_000);
    await p.row(p.accountId, "2026-12-04", "INTEREST CHARGE REVERSAL", -3400);
    await verifyOutcomes(p.userId, { client, now: new Date("2026-12-08T20:00:00Z") });
    expect((await refundRow(p))?.status).toBe("open");
    expect(await savedToDate(p.userId, { client })).toBe(p.before.saved);
  });

  describe("the person's own day, at 3pm and 7pm Pacific across month and year ends", () => {
    it.each(INSTANTS)(
      "$iso (their day $local): a credit that day counts, the day before does not",
      async ({ iso, local }) => {
        const p = await sentAt(iso);
        const now = new Date(new Date(iso).getTime() + 4 * 86_400_000);
        await p.row(p.accountId, addDays(local, -1), "OVERDRAFT FEE REFUND", -3400);
        await verifyOutcomes(p.userId, { client, now });
        expect((await refundRow(p))?.status).toBe("open");
        await p.row(p.accountId, local, "OVERDRAFT FEE REFUND", -3400);
        await verifyOutcomes(p.userId, { client, now });
        expect(await refundRow(p)).toMatchObject({ status: "partial", confirmedCents: 3400 });
        expect(await savedToDate(p.userId, { client })).toBe(p.before.saved + 3400);
        const view = await loadView(p.userId, ENTRY, p.findingId, { client, now });
        expect(view?.doneOn).toBe(local);
        expect(view?.check?.line.startsWith("$34.00 came back on")).toBe(true);
      },
    );
  });
});

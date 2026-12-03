import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));

import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { findingOfType } from "./__fixtures__/findings";
import { CARD_SELECT, buildCard, cardHash } from "./cards";
import { markDiyDone, recordDecision } from "./decisions";
import { savingsLedger } from "./ledger";
import { savedToDate } from "./membership/service";

// "I sent it" on a bank-fees sheet: a request sent is not money back. Against a real Postgres, as a
// real account (the person does it themselves). The rows written when the person marks it:
//   bank fees:  decisions.diy_done_at, findings.status = done, audit diy_done, event diy_done, and the
//               fee refund watch's own row `finding:<id>:refund` (open, expected = the message's total of
//               the fees listed). No `finding:<id>` row, nothing in saved-to-date, nothing in the ledger's
//               headline; the ledger lists the open watch as Done, apart (src/planning/outcomes.ts).
//   any other:  the same, and a suggestion_outcomes row "finding:<id>" (expected = the yearly
//               figure, watched) and the decision's yearly figure in saved-to-date, as before.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("marking a request sent, and marking another kind done", () => {
  let client: PrismaClient;
  let userId: string;
  let sequence = 0;

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    userId = (
      await client.user.create({ data: { email: `sent-${crypto.randomUUID()}@example.com` } })
    ).id;
    // A real account (an import): its yes is a do-it-yourself answer.
    await client.account.create({
      data: { userId, name: "Checking", type: "depository", source: "csv" },
    });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
  });
  beforeEach(() => {
    vi.mocked(track).mockReset();
    vi.mocked(logAudit).mockReset();
  });

  async function diy(type: Parameters<typeof findingOfType>[0]) {
    const fixture = findingOfType(type);
    sequence += 1;
    const f = await client.finding.create({
      data: {
        userId,
        type: fixture.type,
        key: `${fixture.key}-sent-${sequence}`,
        title: fixture.title,
        annualSavingsCents: fixture.annualSavingsCents,
        amountCents: fixture.amountCents,
        confidence: fixture.confidence,
        evidence: fixture.evidence as Prisma.InputJsonObject,
      },
      select: { ...CARD_SELECT, status: true },
    });
    const result = await recordDecision(
      userId,
      { findingId: f.id, choice: "yes", cardHash: cardHash(buildCard(f)) },
      { client },
    );
    return { f, result };
  }
  const outcomes = (findingId: string) =>
    client.suggestionOutcome.count({ where: { userId, suggestionKey: `finding:${findingId}` } });
  const entryFor = async (findingId: string) =>
    (await savingsLedger(userId, { client })).entries.find((e) => e.key === `finding:${findingId}`);

  it("records that it was sent and watches for the credit: one open row, nothing saved, nothing in the headline", async () => {
    const { f, result } = await diy("bank_fees");
    expect(f.annualSavingsCents).toBeGreaterThan(0);
    const before = {
      saved: await savedToDate(userId, { client }),
      ledger: await savingsLedger(userId, { client }),
    };

    await markDiyDone(userId, result.decisionId, { client });
    await markDiyDone(userId, result.decisionId, { client });

    // What is written: the day it was sent, the finding done, the audit line, the funnel event.
    const decision = await client.decision.findUniqueOrThrow({ where: { id: result.decisionId } });
    expect(decision.diyDoneAt).not.toBeNull();
    expect((await client.finding.findUniqueOrThrow({ where: { id: f.id } })).status).toBe("done");
    expect(logAudit).toHaveBeenCalledWith(
      expect.anything(),
      "diy_done",
      expect.anything(),
      expect.anything(),
    );
    expect(vi.mocked(track).mock.calls.filter(([, e]) => e === "diy_done")).toHaveLength(1);
    // What is not: a record of an expected yearly saving, a figure in saved-to-date, a headline entry.
    expect(await outcomes(f.id)).toBe(0);
    const watch = await client.suggestionOutcome.findMany({
      where: { userId, suggestionKey: `finding:${f.id}:refund` },
    });
    expect(watch).toHaveLength(1);
    expect(watch[0]).toMatchObject({ status: "open", confirmedCents: null });
    expect((watch[0].watch as { kind: string }).kind).toBe("fee_refund");
    expect(await savedToDate(userId, { client })).toBe(before.saved);
    const ledger = await savingsLedger(userId, { client });
    expect(await entryFor(f.id)).toBeUndefined();
    for (const key of ["savedCents", "heldCents", "saidYesCents"] as const) {
      expect(ledger[key], key).toBe(before.ledger[key]);
    }
    // The open watch adds no amount anywhere: no figure on the ledger (Done and Estimates unchanged),
    // listed as a request sent.
    expect(ledger.doneCents).toBe(before.ledger.doneCents);
    const entry = ledger.entries.find((e) => e.key === `finding:${f.id}:refund`);
    expect(entry).toMatchObject({ state: "done", cents: 0, sent: true });
    expect(watch[0].expectedCents).not.toBe(f.annualSavingsCents);
  });

  it("still counts another kind of finding the way it did: an outcome row, a yearly figure in saved-to-date", async () => {
    const { f, result } = await diy("price_increase");
    const before = await savedToDate(userId, { client });

    await markDiyDone(userId, result.decisionId, { client });

    expect(await outcomes(f.id)).toBe(1);
    expect(await savedToDate(userId, { client })).toBe(before + (f.annualSavingsCents ?? 0));
    expect((await entryFor(f.id))?.state).toBe("done");
  });
});

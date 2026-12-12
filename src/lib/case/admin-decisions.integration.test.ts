import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type FindingType, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => true),
  onSampleDataOnly: vi.fn(async () => false),
}));
vi.mock("@/lib/agent/mail", async (original) => ({
  ...(await original<typeof import("@/lib/agent/mail")>()),
  mailMode: () => "simulated",
}));

// A record the page can't read as one: stood in for by a point that makes showing it fail.
vi.mock("./decision-words", async (original) => {
  const real = await original<typeof import("./decision-words")>();
  return {
    ...real,
    shownDecision: (row: Parameters<typeof real.shownDecision>[0]) => {
      if (row.point === "unreadable") throw new Error("no way to read this");
      return real.shownDecision(row);
    },
  };
});

import { findingOfType } from "@/lib/__fixtures__/findings";
import { readReplyByRules } from "@/lib/agent/read-reply";
import { agentStep, handleReply } from "@/lib/agent/run";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision as approveCard } from "@/lib/decisions";
import { caseTimeline } from "./admin-view";
import { noLongerWanted } from "./choices";
import { advanceCase, recordDecision, withCase } from "./log";

// The team's view of a case's decisions, read from a real, migrated Postgres after the engine has
// worked the case itself.

const url = process.env.TEST_DATABASE_URL;
const ADMIN = { id: "admin_view", email: "team@example.com" };

describe.runIf(url)("the team's view of a case's decisions", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);

  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.job.deleteMany({
      where: { OR: created.map((id) => ({ payload: { path: ["userId"], equals: id } })) },
    });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  async function approved(type: FindingType = "duplicate_charge") {
    const user = await client.user.create({
      data: { email: `shown-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
    });
    created.push(user.id);
    const f = findingOfType(type);
    const finding = await client.finding.create({
      data: {
        userId: user.id,
        type: f.type,
        key: `${f.key}-${crypto.randomUUID()}`,
        title: f.title,
        annualSavingsCents: f.annualSavingsCents,
        amountCents: f.amountCents,
        confidence: f.confidence,
        evidence: f.evidence as Prisma.InputJsonObject,
      },
      select: CARD_SELECT,
    });
    const { actionId } = await approveCard(
      user.id,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client },
    );
    return { userId: user.id, actionId: actionId! };
  }

  it("shows each event's decision and rule, and a choice no event came of in its place", async () => {
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify });
    await withCase(
      userId,
      actionId,
      async (tx, held) => recordDecision(tx, held!, noLongerWanted("follow_up")),
      client,
    );
    const { replyToken } = await client.action.findUniqueOrThrow({ where: { id: actionId } });
    const first = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    await handleReply(
      `reply+${replyToken}@agent.jane.test`,
      {
        from: first.toAddress,
        subject: "Re",
        body: simulatedBody("done", "request_refund", "Target"),
        verified: true,
      },
      { client, notify, read: (r) => Promise.resolve(readReplyByRules(r.body)) },
    );

    const { entries } = await caseTimeline(ADMIN, actionId, { client });
    expect(entries.map((e) => [e.seq, e.words, e.decision?.chosen, e.noRecord])).toEqual([
      [1, "The agent took it on", "Start now", false],
      [2, "Decided to write to the company", "Email the company", false],
      [3, "Sent the request", "Send it", false],
      [null, "Decided: don't send it", "Don't send it", false],
      [4, "A reply came in", "Read it", false],
      [5, "Read: the company did it", "They did it", false],
    ]);
    expect(entries.at(-1)!.rule).toEqual({
      before: "In progress, Jane is working on it",
      after: "Done, Jane is finished",
      setOff: ["The person is told"],
      reason: "The company did it, so it's done",
    });
    expect(entries.at(-1)!.decision!.by).toBe("Jane's word rules");
    // No code shows through: every one the engine wrote had words.
    expect(JSON.stringify(entries.map((e) => e.decision))).not.toMatch(/[a-z]_[a-z]/);
  });

  // A case the engine has worked, with the number of the next record.
  async function worked() {
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify });
    const next = (await client.caseDecision.count({ where: { actionId } })) + 1;
    const events = await client.caseEvent.findMany({
      where: { actionId },
      orderBy: { seq: "asc" },
    });
    return { userId, actionId, next, events };
  }

  const odd = (userId: string, actionId: string, seq: number, over: Record<string, unknown>) =>
    client.caseDecision.create({
      data: {
        userId,
        actionId,
        seq,
        point: "next_step",
        options: [],
        chosen: "email",
        decidedBy: "code",
        ...over,
      } as Prisma.CaseDecisionUncheckedCreateInput,
    });

  it("shows a record of an odd shape, and the rest of the timeline as usual", async () => {
    const { userId, actionId, next, events } = await worked();
    const last = events.at(-1)!;
    const before = (await caseTimeline(ADMIN, actionId, { client })).entries;
    await odd(userId, actionId, next, {
      eventSeq: last.seq,
      options: [null, 5, { code: 7 }, { code: "email", open: "yes" }],
      facts: { note: { deep: [1] }, limit: [{}] },
      why: [null, 4],
      ai: { ms: "slow", model: 5 },
    });
    const { entries } = await caseTimeline(ADMIN, actionId, { client });
    expect(entries.map((e) => e.words)).toEqual(before.map((e) => e.words));
    expect(entries.slice(0, -1)).toEqual(before.slice(0, -1));
    expect(entries.at(-1)).toMatchObject({ unshown: false });
    expect(entries.at(-1)!.decision!.options.map((o) => o.words)).toEqual(["Email the company"]);
  });

  it("gives a record it can't read one line and leaves the rest alone", async () => {
    const { userId, actionId, next, events } = await worked();
    await odd(userId, actionId, next, { point: "unreadable", eventSeq: events.at(-1)!.seq });
    await odd(userId, actionId, next + 1, { point: "unreadable", eventSeq: null });
    const { entries } = await caseTimeline(ADMIN, actionId, { client });
    const unreadable = entries.filter((e) => e.unshown);
    expect(unreadable.map((e) => [e.seq === null, e.words, e.decision])).toEqual([
      [false, expect.any(String), null],
      [true, "A decision was made", null],
    ]);
    // Every other row has its decision, as before.
    expect(entries.filter((e) => !e.unshown && e.seq !== null).every((e) => e.decision)).toBe(true);
  });

  it("places a choice no event came of by the records' order, not by two clocks", async () => {
    const { userId, actionId, next, events } = await worked();
    // Written, by a runner whose clock was far behind, after the second event's record.
    await odd(userId, actionId, next, {
      point: "still_wanted",
      options: [{ code: "skip", open: true, blockedBy: null }],
      chosen: "skip",
      eventSeq: null,
      createdAt: new Date("2000-01-01T00:00:00Z"),
    });
    const { entries } = await caseTimeline(ADMIN, actionId, { client });
    const at = entries.findIndex((e) => e.seq === null);
    // After the event of the last record before it: the last event.
    expect(at).toBe(events.length);
  });

  it("works out the steps of a case from before records, and says none was kept", async () => {
    const { userId, actionId } = await approved("insurance_reshop");
    await client.action.update({
      where: { id: actionId },
      data: { status: "in_progress", agentState: "waiting_reply" },
    });
    await advanceCase(
      userId,
      actionId,
      { type: "reply_kept", at: new Date(), messageId: "m", why: "unverified" },
      {},
      client,
    );
    const { entries } = await caseTimeline(ADMIN, actionId, { client });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      decision: null,
      noRecord: true,
      rule: { reason: "A note on the case: nothing changes", setOff: [] },
    });
  });
});

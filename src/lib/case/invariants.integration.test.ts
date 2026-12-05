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

import { findingOfType } from "@/lib/__fixtures__/findings";
import { readReplyByRules } from "@/lib/agent/read-reply";
import { agentStep, handleReply } from "@/lib/agent/run";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { runInvariants } from "@/lib/invariants/nightly";
import { caseChecks } from "./invariants";
import { replay } from "./replay";

// What must hold of every case, checked on a real, migrated Postgres; and the one writer at a time
// that makes it hold.

const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;

describe.runIf(url)("what must hold of the agent's cases", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);
  const read = (r: { subject: string; body: string }) => Promise.resolve(readReplyByRules(r.body));

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.job.deleteMany({
      where: { OR: created.map((id) => ({ payload: { path: ["userId"], equals: id } })) },
    });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  async function approved(type: FindingType = "duplicate_charge") {
    const user = await client.user.create({
      data: { email: `checks-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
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
    const { actionId } = await recordDecision(
      user.id,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client },
    );
    return { userId: user.id, actionId: actionId! };
  }

  async function waiting() {
    const one = await approved();
    await agentStep(one.userId, one.actionId, { client, notify });
    return one;
  }

  const checks = (userId: string, now = new Date()) => caseChecks({ client, only: userId, now });
  const fine = { waiting: 1, offLog: [], withoutWakeUp: [], manyWakeUps: [], overdueJobs: 0 };
  const row = (id: string) => client.action.findUniqueOrThrow({ where: { id } });
  const reply = async (actionId: string, body: string) => {
    const { replyToken } = await row(actionId);
    const first = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    return handleReply(
      `reply+${replyToken}@agent.jane.test`,
      { from: first.toAddress, subject: "Re", body, verified: true },
      { client, read, notify },
    );
  };

  it("holds as the agent goes: taken on, written, and waiting", async () => {
    const taken = await approved();
    expect(await checks(taken.userId)).toEqual(fine);
    const sent = await waiting();
    expect(await checks(sent.userId)).toEqual(fine);
    await reply(sent.actionId, simulatedBody("needs_info", "request_refund", "Target"));
    // The question is the person's to answer: nothing needs to wake it.
    expect(await checks(sent.userId)).toEqual({ ...fine, waiting: 0 });
  });

  it("lists a case nothing will wake, by its id and nothing else", async () => {
    const { userId, actionId } = await waiting();
    await client.job.deleteMany({ where: { payload: { path: ["actionId"], equals: actionId } } });
    // Its moment alone still wakes a wait: the daily follow-up run reads it.
    expect(await checks(userId)).toEqual(fine);
    const found = await checks(userId, new Date(Date.now() + 10 * DAY));
    expect(found.withoutWakeUp).toEqual([actionId]);
    const night = await runInvariants({
      client,
      only: userId,
      now: new Date(Date.now() + 10 * DAY),
    });
    expect(night.broken).toContain("caseWithoutWakeUp");
    expect(night.cases).toMatchObject({ waiting: 1, withoutWakeUp: 1, offLog: 0 });
    expect(JSON.stringify(night.cases)).not.toContain(actionId);
  });

  it("doesn't count a timer the case has moved on from", async () => {
    const { userId, actionId } = await waiting();
    await client.job.deleteMany({
      where: { kind: "agent_simulated_reply", payload: { path: ["actionId"], equals: actionId } },
    });
    await client.action.update({ where: { id: actionId }, data: { agentNextAt: null } });
    expect((await checks(userId)).withoutWakeUp).toEqual([actionId]);
  });

  it("says when two things will wake one case, and when the queue isn't being run", async () => {
    const { userId, actionId } = await approved();
    await client.job.create({ data: { kind: "agent_step", payload: { userId, actionId } } });
    expect((await checks(userId)).manyWakeUps).toEqual([actionId]);
    expect((await checks(userId, new Date(Date.now() + DAY))).overdueJobs).toBe(2);
  });

  it("shows a change made beside the log", async () => {
    const { userId, actionId } = await waiting();
    // As a writer that took no hold and logged nothing would leave it.
    await client.action.update({ where: { id: actionId }, data: { status: "done" } });
    expect((await checks(userId)).offLog).toEqual([actionId]);
    expect((await runInvariants({ client, only: userId })).broken).toContain("caseLogOffItsRow");
  });

  it.each([1, 2, 3, 4, 5])(
    "gives one consistent case when a reply and a timer arrive in the same instant (%i)",
    async () => {
      const { userId, actionId } = await waiting();
      const due = new Date((await row(actionId)).agentNextAt!.getTime() + 1_000);
      const [replied, stepped] = await Promise.all([
        reply(actionId, simulatedBody("done", "request_refund", "Target")),
        agentStep(userId, actionId, { client, notify, now: due }),
      ]);
      const action = await row(actionId);
      expect(action).toMatchObject({ status: "done", agentState: "finished" });
      expect(replied).toBe("acted");
      expect(["followed_up", "waiting", "skipped"]).toContain(stepped);
      const log = await client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } });
      expect(log.map((e) => e.seq)).toEqual(log.map((_, i) => i + 1));
      expect(replay(log)).toEqual({ state: { status: "done", agent: "finished" }, refused: [] });
      // At most the one follow-up, and it is on record if it left.
      const outbound = await client.agentMessage.count({
        where: { actionId, direction: "outbound" },
      });
      expect(outbound).toBe(
        1 + log.filter((e) => e.type === "follow_up_sent" || e.type === "late_send").length,
      );
    },
  );
});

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
import { agentStep, handleReply, runAgentFollowUps } from "@/lib/agent/run";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { answerOffer, handleCallResult } from "@/lib/voice/calls";

// The agent's attempts as it makes them (case_steps), against a real, migrated Postgres: the email
// thread is step 1, and every event points at it.

const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;

describe.runIf(url)("an action's attempts", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);
  const read = (r: { subject: string; body: string }) => Promise.resolve(readReplyByRules(r.body));

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  async function approved(type: FindingType = "duplicate_charge") {
    const user = await client.user.create({
      data: { email: `steps-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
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

  const steps = (actionId: string) =>
    client.caseStep.findMany({ where: { actionId }, orderBy: { position: "asc" } });
  const events = (actionId: string) =>
    client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } });
  const reply = async (actionId: string, body: string) => {
    const action = await client.action.findUniqueOrThrow({ where: { id: actionId } });
    const { toAddress } = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    return handleReply(
      `reply+${action.replyToken}@agent.jane.test`,
      { from: toAddress, subject: "Re", body, verified: true },
      { client, read, notify },
    );
  };

  it("records the email thread as step 1, with every event from its start pointing at it", async () => {
    const { userId, actionId } = await approved();
    expect(await steps(actionId)).toEqual([]);
    await agentStep(userId, actionId, { client, notify });
    expect(await steps(actionId)).toMatchObject([
      { position: 1, channel: "email", status: "waiting", result: null },
    ]);
    await reply(actionId, simulatedBody("needs_info", "request_refund", "Target"));
    expect(await steps(actionId)).toMatchObject([{ status: "waiting" }]);
    await reply(actionId, simulatedBody("done", "request_refund", "Target"));
    const [only, ...more] = await steps(actionId);
    expect(more).toEqual([]);
    expect(only).toMatchObject({ status: "done", result: "done" });
    const log = await events(actionId);
    expect(log[0]).toMatchObject({ type: "started", stepId: null });
    expect(log.slice(1).every((e) => e.stepId === only!.id)).toBe(true);
  });

  it("fails the step when the follow-ups run out, and keeps pointing late arrivals at it", async () => {
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify });
    for (const days of [4, 8, 12]) {
      await runAgentFollowUps({
        client,
        now: new Date(Date.now() + days * DAY),
        userIds: [userId],
      });
    }
    await reply(actionId, simulatedBody("done", "request_refund", "Target"));
    const [only] = await steps(actionId);
    expect(only).toMatchObject({ position: 1, status: "failed", result: "no_reply" });
    expect((await events(actionId)).at(-1)).toMatchObject({ type: "reply_kept", stepId: only!.id });
  });

  it("records a phone call as a voice step", async () => {
    const { userId, actionId } = await approved("bill_negotiation");
    await agentStep(userId, actionId, { client, notify });
    const { replyToken } = await client.action.findUniqueOrThrow({ where: { id: actionId } });
    await handleCallResult(
      replyToken!,
      { outcome: "offer", transcript: "…", newMonthlyCents: null, offer: "a two-year plan" },
      { client, notify },
    );
    expect(await steps(actionId)).toMatchObject([{ channel: "voice", status: "waiting" }]);
    await answerOffer(userId, actionId, false, { client, notify });
    expect(await steps(actionId)).toMatchObject([
      { channel: "voice", status: "failed", result: "offer_declined" },
    ]);
  });

  it("records the thread of an action already under way from its first reply", async () => {
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify });
    // As it will find them the day steps arrive: a thread, and no step.
    await client.caseStep.deleteMany({ where: { actionId } });
    await reply(actionId, simulatedBody("done", "request_refund", "Target"));
    expect(await steps(actionId)).toMatchObject([
      { position: 1, channel: "email", status: "done" },
    ]);
  });
});

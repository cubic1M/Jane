import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type FindingType, type Prisma } from "@/generated/prisma/client";

const mail = vi.hoisted(() => ({ mode: "email" as "simulated" | "email" }));

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => true),
  onSampleDataOnly: vi.fn(async () => false),
}));
vi.mock("@/lib/agent/mail", async (original) => ({
  ...(await original<typeof import("@/lib/agent/mail")>()),
  mailMode: () => mail.mode,
}));

import { AGENT_FOLLOW_UP_DAYS } from "@/config/agent";
import { JOB_MAX_ATTEMPTS } from "@/config/jobs";
import { findingOfType } from "@/lib/__fixtures__/findings";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { changeActionStatus } from "@/lib/concierge";
import { conciergeMode } from "@/lib/concierge-mode";
import { recordDecision } from "@/lib/decisions";
import { runJob, type Handlers, type JobPayload } from "@/lib/jobs";
import { handleCallResult } from "@/lib/voice/calls";
import { readReplyByRules } from "./read-reply";
import { agentStep, handleReply } from "./run";
import { executeSend } from "./send";
import { simulatedBody } from "./simulated-company";

// What the agent decides to do is written with the decision, and done once (the outbox), against a
// real, migrated Postgres. The mail provider is a stand-in that counts what it is asked to send.

const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
const ADMIN = { id: "admin_1", email: "team@example.com" };

describe.runIf(url)("the agent's outbox", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const merchantKeys: string[] = [];
  const notify = vi.fn(async () => undefined);
  const deliver = vi.fn(async (_mail: { idempotencyKey?: string }) => undefined);
  const read = (r: { subject: string; body: string }) => Promise.resolve(readReplyByRules(r.body));

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    mail.mode = "email";
    deliver.mockReset();
    deliver.mockImplementation(async () => undefined);
  });
  afterAll(async () => {
    await client.job.deleteMany({
      where: { OR: created.map((id) => ({ payload: { path: ["userId"], equals: id } })) },
    });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.merchant.deleteMany({ where: { key: { in: merchantKeys } } });
    await client.$disconnect();
  });

  // An approved request to a company of the test's own, which has a support address.
  async function approved(type: FindingType = "duplicate_charge") {
    const letters = Array.from(
      crypto.getRandomValues(new Uint8Array(14)),
      (n) => "abcdefghijklmnopqrstuvwxyz"[n % 26],
    ).join("");
    const merchant = `Outbox${letters}`;
    merchantKeys.push(merchant.toLowerCase());
    await client.merchant.create({
      data: {
        key: merchant.toLowerCase(),
        name: merchant,
        supportEmail: `help@${merchant.toLowerCase()}.example`,
      },
    });
    const user = await client.user.create({
      data: { email: `outbox-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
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
        evidence: { ...(f.evidence as Prisma.InputJsonObject), merchant },
      },
      select: CARD_SELECT,
    });
    const { actionId, agentJobId } = await recordDecision(
      user.id,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client },
    );
    return { userId: user.id, actionId: actionId!, agentJobId: agentJobId! };
  }

  async function waiting() {
    const one = await approved();
    await agentStep(one.userId, one.actionId, { client, notify, send: deliver });
    deliver.mockClear();
    return one;
  }

  const jobs = (actionId: string, kind: string) =>
    client.job.findMany({
      where: { kind, payload: { path: ["actionId"], equals: actionId } },
      orderBy: { createdAt: "asc" },
    });
  const row = (id: string) => client.action.findUniqueOrThrow({ where: { id } });
  const types = async (actionId: string) =>
    (await client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } })).map(
      (e) => e.type,
    );
  const emails = (actionId: string) =>
    client.agentMessage.count({ where: { actionId, direction: "outbound" } });
  const handlers = (now: Date): Handlers => ({
    agent_send: (payload, attempt) =>
      executeSend(payload, attempt, { client, now, notify, send: deliver }),
    agent_step: (payload) =>
      agentStep(payload.userId, payload.actionId!, {
        client,
        now,
        notify,
        send: deliver,
        timer: payload.wakeAt
          ? { wakeAt: payload.wakeAt, revision: payload.revision ?? 0 }
          : undefined,
      }),
  });

  it("writes the first step's job with the start, held back as the approval was", async () => {
    const { actionId, agentJobId } = await approved();
    expect(await jobs(actionId, "agent_step")).toMatchObject([
      { id: agentJobId, status: "queued" },
    ]);
    expect(await types(actionId)).toEqual(["started"]);
  });

  it("gives each email a key of the action, the step and the attempt", async () => {
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify, send: deliver });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]![0].idempotencyKey).toBe(`agent:${actionId}:1:1`);
    const [job] = await jobs(actionId, "agent_send");
    expect(job).toMatchObject({ status: "done", payload: { key: `${actionId}:1:1` } });
    // Ids and codes only: nothing of the email is in the queue.
    expect(JSON.stringify(job!.payload)).not.toMatch(/@|Alex|\s/);
  });

  it("does nothing the second time the same send job runs", async () => {
    const { actionId } = await waiting();
    const [job] = await jobs(actionId, "agent_send");
    const payload = job!.payload as unknown as JobPayload;
    expect(
      await executeSend(
        payload,
        { attempts: 2, maxAttempts: JOB_MAX_ATTEMPTS },
        { client, send: deliver },
      ),
    ).toBe("skipped");
    await client.job.update({ where: { id: job!.id }, data: { status: "queued" } });
    expect(await runJob(job!.id, { client, handlers: handlers(new Date()) })).toBe("done");
    expect(deliver).not.toHaveBeenCalled();
    expect(await emails(actionId)).toBe(1);
  });

  it("sends once when the same send job runs twice at once", async () => {
    const { userId, actionId } = await approved();
    // The first try fails, so the job is waiting with the email still to go.
    deliver.mockRejectedValueOnce(new Error("mail down"));
    await expect(agentStep(userId, actionId, { client, notify, send: deliver })).rejects.toThrow(
      "mail down",
    );
    const [job] = await jobs(actionId, "agent_send");
    deliver.mockClear();
    deliver.mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const run = () =>
      executeSend(
        job!.payload as unknown as JobPayload,
        { attempts: 2, maxAttempts: JOB_MAX_ATTEMPTS },
        { client, notify, send: deliver },
      );
    expect((await Promise.all([run(), run()])).toSorted()).toEqual(["sent", "skipped"]);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(await emails(actionId)).toBe(1);
    expect((await types(actionId)).filter((t) => t === "request_sent")).toHaveLength(1);
  });

  it("keeps a failed send in the queue under the same key, and sends no other meanwhile", async () => {
    const { userId, actionId } = await approved();
    deliver.mockRejectedValueOnce(new Error("mail down"));
    await expect(agentStep(userId, actionId, { client, notify, send: deliver })).rejects.toThrow();
    const [job] = await jobs(actionId, "agent_send");
    expect(job).toMatchObject({ status: "queued", attempts: 1 });
    expect(job!.runAt.getTime()).toBeGreaterThan(Date.now());
    expect(await agentStep(userId, actionId, { client, notify, send: deliver })).toBe("waiting");
    expect(await jobs(actionId, "agent_send")).toHaveLength(1);
    const later = new Date(job!.runAt.getTime() + 1_000);
    expect(await runJob(job!.id, { client, now: later, handlers: handlers(later) })).toBe("done");
    expect(deliver.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([
      `agent:${actionId}:1:1`,
      `agent:${actionId}:1:1`,
    ]);
    expect(await emails(actionId)).toBe(1);
    expect(await row(actionId)).toMatchObject({ agentState: "waiting_reply" });
  });

  it("doesn't retry an email once the account may no longer be acted on", async () => {
    const { userId, actionId } = await approved();
    deliver.mockRejectedValueOnce(new Error("mail down"));
    await expect(agentStep(userId, actionId, { client, notify, send: deliver })).rejects.toThrow();
    const [job] = await jobs(actionId, "agent_send");
    deliver.mockClear();
    // A real bank was linked beside the demo one before the retry came round.
    vi.mocked(conciergeMode).mockResolvedValueOnce(false);
    const later = new Date(job!.runAt.getTime() + 1_000);
    expect(await runJob(job!.id, { client, now: later, handlers: handlers(later) })).toBe("done");
    expect(deliver).not.toHaveBeenCalled();
    expect(await row(actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
  });

  it("passes the case to the team when the email never goes", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementation(async () => {
      throw new Error("mail down");
    });
    await expect(agentStep(userId, actionId, { client, notify, send: deliver })).rejects.toThrow();
    let now = new Date();
    for (let i = 1; i < JOB_MAX_ATTEMPTS; i += 1) {
      const [job] = await jobs(actionId, "agent_send");
      now = new Date(job!.runAt.getTime() + 1_000);
      await runJob(job!.id, { client, now, handlers: handlers(now) });
    }
    expect(await row(actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
    expect((await row(actionId)).handoffReason).toContain("didn't send after 5 tries");
    expect((await types(actionId)).at(-1)).toBe("handed_off");
  });

  it("writes the timer with the wait, and follows up when it fires", async () => {
    const { actionId } = await waiting();
    const action = await row(actionId);
    const timer = (await jobs(actionId, "agent_step")).at(-1)!;
    expect(timer).toMatchObject({
      status: "queued",
      runAt: action.agentNextAt,
      payload: { wakeAt: action.agentNextAt!.toISOString(), revision: 0 },
    });
    const then = new Date(action.agentNextAt!.getTime() + 1_000);
    expect(await runJob(timer.id, { client, now: then, handlers: handlers(then) })).toBe("done");
    expect(await emails(actionId)).toBe(2);
    expect(await row(actionId)).toMatchObject({ agentFollowUps: 1 });
    // The next timer is there for the new wait.
    expect((await jobs(actionId, "agent_step")).at(-1)).toMatchObject({
      status: "queued",
      runAt: (await row(actionId)).agentNextAt,
    });
  });

  it("lets a timer do nothing once the case has moved on", async () => {
    const answered = await waiting();
    const taken = await waiting();
    const timers = await Promise.all(
      [answered, taken].map(async (c) => (await jobs(c.actionId, "agent_step")).at(-1)!),
    );
    // One company asks something, and Jane answers: the wait starts again from later.
    const { replyToken } = await row(answered.actionId);
    const first = await client.agentMessage.findFirstOrThrow({
      where: { actionId: answered.actionId, direction: "outbound" },
    });
    await handleReply(
      `reply+${replyToken}@agent.jane.test`,
      {
        from: first.toAddress,
        subject: "Re",
        body: "Could you confirm the email on the account?",
        verified: true,
      },
      { client, read, notify, send: deliver, now: new Date(Date.now() + DAY) },
    );
    // The team takes the other over.
    await changeActionStatus(
      ADMIN,
      taken.actionId,
      {
        status: "waiting_on_user",
        assignee: null,
        notes: null,
        userTodo: "Send the receipt.",
        failureReason: null,
        minutesSpent: null,
      },
      { client, notify },
    );
    deliver.mockClear();
    const then = new Date(Date.now() + (AGENT_FOLLOW_UP_DAYS * DAY + 60_000));
    for (const timer of timers) {
      expect(await runJob(timer.id, { client, now: then, handlers: handlers(then) })).toBe("done");
    }
    expect(deliver).not.toHaveBeenCalled();
    expect(await types(taken.actionId)).not.toContain("follow_up_due");
    expect(await types(answered.actionId)).not.toContain("follow_up_due");
  });

  const deliverReply = async (
    actionId: string,
    body: string,
    over: { verified?: boolean } = {},
  ) => {
    const { replyToken } = await row(actionId);
    const first = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    return handleReply(
      `reply+${replyToken}@agent.jane.test`,
      { from: first.toAddress, subject: "Re", body, verified: true, ...over },
      { client, read, notify, send: deliver },
    );
  };
  const events = async (actionId: string, type: string) =>
    (await types(actionId)).filter((t) => t === type).length;

  it("logs a reply delivered twice once, read or kept", async () => {
    const { actionId } = await waiting();
    const question = "Could you confirm the email on the account?";
    await deliverReply(actionId, question, { verified: false });
    await deliverReply(actionId, question, { verified: false });
    expect(await events(actionId, "reply_kept")).toBe(1);
    await deliverReply(actionId, question);
    // The provider sends the same email again.
    expect(await deliverReply(actionId, question)).toBe("kept");
    expect(await events(actionId, "reply_taken")).toBe(1);
    expect(await events(actionId, "reply_read")).toBe(1);
    expect(await emails(actionId)).toBe(2);
  });

  it("logs a reply delivered twice at once once", async () => {
    const { actionId } = await waiting();
    const body = simulatedBody("done", "request_refund", "Target");
    const results = await Promise.all([deliverReply(actionId, body), deliverReply(actionId, body)]);
    expect(results.toSorted()).toEqual(["acted", "kept"]);
    expect(await events(actionId, "reply_taken")).toBe(1);
    expect(await events(actionId, "reply_kept")).toBe(0);
    expect(await client.agentMessage.count({ where: { actionId, direction: "inbound" } })).toBe(1);
  });

  it("logs a call's result delivered twice once", async () => {
    mail.mode = "simulated";
    const { userId, actionId } = await approved("bill_negotiation");
    await agentStep(userId, actionId, { client, notify });
    const { replyToken } = await row(actionId);
    const result = {
      outcome: "refused" as const,
      transcript: "Provider: no offers.",
      newMonthlyCents: null,
      offer: null,
    };
    expect(await handleCallResult(replyToken!, result, { client, notify })).toBe("acted");
    expect(await handleCallResult(replyToken!, result, { client, notify })).toBe("kept");
    expect(await events(actionId, "call_read")).toBe(1);
    expect(await events(actionId, "reply_kept")).toBe(0);
  });

  it("answers the company's question from a job that holds which facts, not the facts", async () => {
    const { actionId } = await waiting();
    await deliverReply(actionId, "Could you confirm the email on the account?");
    const answer = (await jobs(actionId, "agent_send")).at(-1)!;
    expect(answer).toMatchObject({
      status: "done",
      payload: { send: "answer", facts: ["account_email"] },
    });
    expect(JSON.stringify(answer.payload)).not.toContain("@");
  });
});

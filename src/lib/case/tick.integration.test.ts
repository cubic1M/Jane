import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => true),
  onSampleDataOnly: vi.fn(async () => false),
}));

import { JOB_MAX_ATTEMPTS, JOB_STUCK_MINUTES } from "@/config/jobs";
import { findingOfType } from "@/lib/__fixtures__/findings";
import { readReplyByRules } from "@/lib/agent/read-reply";
import { agentStep, handleReply, readTakenReply } from "@/lib/agent/run";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { enqueueJob, runJob, type JobPayload } from "@/lib/jobs";
import { tick } from "./tick";

// The clock and the reply that is read as it arrives, against a real, migrated Postgres.

const url = process.env.TEST_DATABASE_URL;
const MINUTE = 60 * 1000;

describe.runIf(url)("the clock", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);
  const read = vi.fn((r: { subject: string; body: string }) =>
    Promise.resolve(readReplyByRules(r.body)),
  );

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    read.mockReset();
    read.mockImplementation((r) => Promise.resolve(readReplyByRules(r.body)));
  });
  afterAll(async () => {
    await client.job.deleteMany({
      where: { OR: created.map((id) => ({ payload: { path: ["userId"], equals: id } })) },
    });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  async function waiting() {
    const user = await client.user.create({
      data: { email: `tick-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
    });
    created.push(user.id);
    const f = findingOfType("duplicate_charge");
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
    await agentStep(user.id, actionId!, { client, notify });
    return { userId: user.id, actionId: actionId! };
  }

  const row = (id: string) => client.action.findUniqueOrThrow({ where: { id } });
  const types = async (actionId: string) =>
    (await client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } })).map(
      (e) => e.type,
    );
  const jobs = (actionId: string, kind: string) =>
    client.job.findMany({
      where: { kind, payload: { path: ["actionId"], equals: actionId } },
      orderBy: { createdAt: "asc" },
    });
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
  const done = () => simulatedBody("done", "request_refund", "Target");

  it("asks the database one question when nothing is due, and stops", async () => {
    const seen: string[] = [];
    const watched = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url! }),
      log: [{ emit: "event", level: "query" }],
    });
    watched.$on("query", (e) => seen.push(e.query));
    // Long before any job in this database was due.
    const summary = await tick({ client: watched, now: new Date("1990-01-01T00:00:00Z") });
    await watched.$disconnect();
    expect(summary).toEqual({ due: false, done: 0, retried: 0, failed: 0 });
    const asked = seen.filter((q) => !/^(BEGIN|COMMIT|DEALLOCATE)|set_config/i.test(q));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^SELECT .*"jobs"/);
  });

  it("answers that question from the queue's index", async () => {
    const plan = await client.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      return tx.$queryRaw<{ "QUERY PLAN": string }[]>`
        EXPLAIN SELECT id FROM jobs
        WHERE status IN ('queued', 'running') AND run_at <= now() AND kind = 'agent_step' LIMIT 1`;
    });
    expect(plan.map((p) => p["QUERY PLAN"]).join("\n")).toContain("jobs_status_run_at_idx");
  });

  it("runs the agent's due jobs, and no other kind", async () => {
    const { userId, actionId } = await waiting();
    const other = await enqueueJob("explain_findings", { userId }, { client });
    const [simulated] = await jobs(actionId, "agent_simulated_reply");
    // The queued simulated reply, run by the real handlers against the test database is the
    // clock's to run; here it is enough that it is claimed and the other kind is left.
    await client.job.update({
      where: { id: simulated!.id },
      data: { kind: "find_support_contact", payload: { userId, actionId: "gone" } },
    });
    const summary = await tick({ client, userIds: [userId] });
    expect(summary.due).toBe(true);
    expect(await client.job.findUniqueOrThrow({ where: { id: other } })).toMatchObject({
      status: "queued",
      attempts: 0,
    });
    expect(await client.job.findUniqueOrThrow({ where: { id: simulated!.id } })).not.toMatchObject({
      attempts: 0,
    });
  });

  it("reads a reply as it arrives, with the reading queued beside it", async () => {
    const { actionId } = await waiting();
    expect(await reply(actionId, done())).toBe("acted");
    expect(await row(actionId)).toMatchObject({ status: "done" });
    expect(await jobs(actionId, "agent_reply")).toMatchObject([{ status: "done", attempts: 1 }]);
  });

  const reader = (now: Date) => ({
    agent_reply: (payload: JobPayload, attempt: { attempts: number; maxAttempts: number }) =>
      readTakenReply(payload, attempt, { client, now, read, notify }),
  });

  it("keeps a reading that fails in the queue, and reads the same message there", async () => {
    const { actionId } = await waiting();
    read.mockRejectedValueOnce(new Error("reader down"));
    await expect(reply(actionId, done())).rejects.toThrow("reader down");
    expect(await row(actionId)).toMatchObject({ agentState: "waiting_reply" });
    const [job] = await jobs(actionId, "agent_reply");
    expect(job).toMatchObject({ status: "queued" });
    const later = new Date(job!.runAt.getTime() + 1_000);
    expect(await runJob(job!.id, { client, now: later, handlers: reader(later) })).toBe("done");
    expect(await row(actionId)).toMatchObject({ status: "done" });
    expect(await client.agentMessage.count({ where: { actionId, direction: "inbound" } })).toBe(1);
    expect(await types(actionId)).toEqual([
      "started",
      "request_due",
      "request_sent",
      "reply_taken",
      "reply_released",
      "reply_taken",
      "reply_read",
    ]);
  });

  it("reads a reply whose reader was lost on the way, once the job is taken back", async () => {
    const { actionId } = await waiting();
    let release = () => {};
    read.mockImplementationOnce(
      () => new Promise((_, reject) => (release = () => reject(new Error("lost")))),
    );
    const lost = reply(actionId, done()).catch(() => "lost");
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    const [job] = await jobs(actionId, "agent_reply");
    expect(job).toMatchObject({ status: "running" });
    const later = new Date(Date.now() + (JOB_STUCK_MINUTES + 1) * MINUTE);
    expect(await runJob(job!.id, { client, now: later, handlers: reader(later) })).toBe("done");
    expect(await row(actionId)).toMatchObject({ status: "done" });
    release();
    await lost;
    // The one that was lost changes nothing when it comes back.
    expect(await row(actionId)).toMatchObject({ status: "done", agentState: "finished" });
    expect((await types(actionId)).filter((t) => t === "reply_read")).toHaveLength(1);
  });

  it("passes a reply that can never be read to the team", async () => {
    const { actionId } = await waiting();
    read.mockImplementation(() => Promise.reject(new Error("reader down")));
    await expect(reply(actionId, done())).rejects.toThrow();
    let [job] = await jobs(actionId, "agent_reply");
    for (let i = 1; i < JOB_MAX_ATTEMPTS; i += 1) {
      const later = new Date(job!.runAt.getTime() + 1_000);
      await runJob(job!.id, { client, now: later, handlers: reader(later) });
      [job] = await jobs(actionId, "agent_reply");
    }
    expect(await row(actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
  });
});

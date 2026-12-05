import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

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
import { logAudit } from "@/lib/audit";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { agentCases, caseTimeline } from "./admin-view";

// The team's view of the agent's cases, read from a real, migrated Postgres.

const url = process.env.TEST_DATABASE_URL;
const ADMIN = { id: "admin_view", email: "team@example.com" };

describe.runIf(url)("the team's view of a case", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);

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

  async function waiting() {
    const user = await client.user.create({
      data: { email: `view-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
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

  it("lays out what happened in order, with the step and the message each is about", async () => {
    const { actionId } = await waiting();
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
    const { entries, steps } = await caseTimeline(ADMIN, actionId, { client });
    expect(entries.map((e) => e.words)).toEqual([
      "The agent took it on",
      "Decided to write to the company",
      "Sent the request",
      "A reply came in",
      "Read: the company did it",
    ]);
    expect(entries.map((e) => e.step)).toEqual([null, 1, 1, 1, 1]);
    expect(steps).toEqual([{ position: 1, channel: "email", status: "done", result: "done" }]);
    const messages = await client.agentMessage.findMany({ where: { actionId } });
    expect(entries[2]!.messageId).toBe(messages.find((m) => m.direction === "outbound")!.id);
    expect(entries[4]!.messageId).toBe(messages.find((m) => m.direction === "inbound")!.id);
    // The timeline repeats nothing a message says.
    expect(JSON.stringify(entries)).not.toContain("refund has been processed");
  });

  it("lists each open case with its last event and what's next, marking one nothing will wake", async () => {
    const [fine, stuck] = [await waiting(), await waiting()];
    await client.job.deleteMany({
      where: { payload: { path: ["actionId"], equals: stuck.actionId } },
    });
    await client.action.update({ where: { id: stuck.actionId }, data: { agentNextAt: null } });
    vi.mocked(logAudit).mockClear();
    const cases = await agentCases(ADMIN, { client });
    const of = (id: string) => cases.find((c) => c.id === id)!;
    expect(of(fine.actionId)).toMatchObject({
      last: { words: "Sent the request" },
      next: { words: "Follow-up timer", missing: false },
    });
    expect(of(stuck.actionId).next).toEqual({ words: "No wake-up set", at: null, missing: true });
    // Looking is on the access log, for each person whose cases were listed.
    const about = vi.mocked(logAudit).mock.calls.map((c) => [c[1], c[2]?.id]);
    expect(about).toContainEqual(["admin_viewed_queue", fine.userId]);
    expect(about).toContainEqual(["admin_viewed_queue", stuck.userId]);
  });
});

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

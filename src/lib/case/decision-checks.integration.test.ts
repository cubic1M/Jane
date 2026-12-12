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
import { agentStep, handleReply } from "@/lib/agent/run";
import { readReplyByRules } from "@/lib/agent/read-reply";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { noLongerWanted } from "./choices";
import { decisionChecks } from "./invariants";
import { advanceCase, recordDecision as recordDecisionOfCase, withCase } from "./log";

// The decision checks over real rows: clean after the engine's own work, and each fault found by
// the case's id. Against a real, migrated Postgres, logged in as the app is.

const url = process.env.TEST_DATABASE_URL;
const clean = { unrecorded: [], choseRuledOut: [], numberGaps: [], trimmed: [] };

describe.runIf(url)("the checks on decision records", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);

  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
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

  // A case the engine has run as far as a reply read.
  async function worked() {
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify });
    const { replyToken } = await client.action.findUniqueOrThrow({ where: { id: actionId } });
    const { toAddress } = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    await handleReply(
      `reply+${replyToken}@agent.jane.test`,
      {
        from: toAddress,
        subject: "Re",
        body: simulatedBody("needs_info", "request_refund", "Target"),
        verified: true,
      },
      { client, read: async (m) => readReplyByRules(m.body), notify },
    );
    return { userId, actionId };
  }

  const checks = (userId: string) => decisionChecks({ client, only: userId });

  it("find nothing wrong with what the engine wrote", async () => {
    const { userId, actionId } = await worked();
    expect(await client.caseDecision.count({ where: { actionId } })).toBeGreaterThan(3);
    expect(await checks(userId)).toEqual(clean);
  });

  it("list a case where a choice was written with no record", async () => {
    const { userId, actionId } = await worked();
    await advanceCase(
      userId,
      actionId,
      { type: "reply_kept", at: new Date(), messageId: "m", why: "unverified" },
      {},
      client,
    );
    expect(await checks(userId)).toEqual({ ...clean, unrecorded: [actionId] });
  });

  it("list a case with a record that chose something ruled out, after a skipped number", async () => {
    const { userId, actionId } = await worked();
    const last = await client.caseDecision.count({ where: { actionId } });
    await client.caseDecision.create({
      data: {
        userId,
        actionId,
        seq: last + 3,
        point: "still_wanted",
        options: [{ code: "send", open: false, blockedBy: "case_moved_on" }],
        chosen: "send",
        why: ["case_moved_on"],
        decidedBy: "code",
      },
    });
    expect(await checks(userId)).toEqual({
      ...clean,
      choseRuledOut: [actionId],
      numberGaps: [actionId],
    });
  });

  it("list a case holding a record that had to be trimmed", async () => {
    const { userId, actionId } = await worked();
    await withCase(
      userId,
      actionId,
      async (tx, held) =>
        recordDecisionOfCase(tx, held!, {
          ...noLongerWanted("follow_up"),
          facts: { note: "a sentence no record may hold" },
        }),
      client,
    );
    expect(await checks(userId)).toEqual({ ...clean, trimmed: [actionId] });
  });

  it("pass over a case from before records were kept", async () => {
    // As it would be: an action with a log and no records at all.
    const { userId, actionId } = await approved("insurance_reshop");
    await client.action.update({
      where: { id: actionId },
      data: { status: "in_progress", agentState: "waiting_reply" },
    });
    await advanceCase(
      userId,
      actionId,
      // From before the first record was written.
      {
        type: "reply_kept",
        at: new Date("2020-01-01T00:00:00Z"),
        messageId: "m",
        why: "unverified",
      },
      {},
      client,
    );
    expect(await client.caseEvent.count({ where: { actionId } })).toBe(1);
    expect(await checks(userId)).toEqual(clean);
  });

  it("list a case none of whose records were kept, once records were being kept", async () => {
    // Records have been written by now (the cases above).
    await worked();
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
    expect(await client.caseDecision.count({ where: { actionId } })).toBe(0);
    expect(await checks(userId)).toEqual({ ...clean, unrecorded: [actionId] });
  });
});

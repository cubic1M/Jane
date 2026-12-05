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

import { findingOfType } from "@/lib/__fixtures__/findings";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { conciergeMode } from "@/lib/concierge-mode";
import { recordDecision } from "@/lib/decisions";
import { replay } from "@/lib/case/replay";
import { AnswerError } from "./action";
import { readReplyByRules } from "./read-reply";
import { agentStep, answerCompany, handleReply } from "./run";
import { simulatedBody } from "./simulated-company";

// The person's own answer to a company asks again, as it is about to go, whether the account may
// be acted on, against a real, migrated Postgres.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the person's answer to a company", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);
  const deliver = vi.fn(async () => undefined);

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    // Nothing a case left unasked carries into the next.
    vi.mocked(conciergeMode).mockReset();
    vi.mocked(conciergeMode).mockResolvedValue(true);
    deliver.mockClear();
  });
  afterAll(async () => {
    await client.job.deleteMany({
      where: { OR: created.map((id) => ({ payload: { path: ["userId"], equals: id } })) },
    });
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  // A request whose company has asked something only the person can answer.
  async function asked() {
    const user = await client.user.create({
      data: { email: `owner-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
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
    const { replyToken } = await client.action.findUniqueOrThrow({ where: { id: actionId! } });
    const first = await client.agentMessage.findFirstOrThrow({
      where: { actionId: actionId!, direction: "outbound" },
    });
    await handleReply(
      `reply+${replyToken}@agent.jane.test`,
      {
        from: first.toAddress,
        subject: "Re",
        body: simulatedBody("needs_info", "request_refund", "Target"),
        verified: true,
      },
      { client, notify, read: (r) => Promise.resolve(readReplyByRules(r.body)) },
    );
    return { userId: user.id, actionId: actionId! };
  }

  const outbound = (actionId: string) =>
    client.agentMessage.count({ where: { actionId, direction: "outbound" } });

  it("doesn't go once the person has real data: the case passes on, and they are told", async () => {
    const { userId, actionId } = await asked();
    const before = await outbound(actionId);
    // A real bank was linked beside the demo one after the company asked.
    vi.mocked(conciergeMode).mockResolvedValueOnce(false);
    const refusal = answerCompany(userId, actionId, "The basic plan.", { client, send: deliver });
    await expect(refusal).rejects.toBeInstanceOf(AnswerError);
    await expect(refusal).rejects.toThrow(
      /^Jane didn't send your answer: your account has real data now/,
    );
    expect(await outbound(actionId)).toBe(before);
    expect(deliver).not.toHaveBeenCalled();
    const action = await client.action.findUniqueOrThrow({ where: { id: actionId } });
    expect(action).toMatchObject({ status: "queued", agentState: "handed_off" });
    expect(action.userTodo).toMatch(/^Jane didn't send your answer/);
    const log = await client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } });
    expect(log.at(-1)).toMatchObject({ type: "handed_off", payload: { why: "real_account" } });
    expect(replay(log)).toEqual({ state: { status: "queued", agent: "handed_off" }, refused: [] });
  });

  it("goes as before while the account is still the demo bank's", async () => {
    const { userId, actionId } = await asked();
    const before = await outbound(actionId);
    await answerCompany(userId, actionId, "The basic plan.", { client });
    expect(await outbound(actionId)).toBe(before + 1);
  });
});

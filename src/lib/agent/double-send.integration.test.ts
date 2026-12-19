import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

// What a test turns on: an audit row that fails once the email has gone, or a draft that fails
// before it goes.
const fail = vi.hoisted(() => ({ audit: false, draft: false }));

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  logAudit: vi.fn(async (_actor: unknown, event: string) => {
    if (event === "agent_message_sent" && fail.audit) {
      fail.audit = false;
      throw new Error("audit_log is down");
    }
  }),
  SYSTEM_ACTOR: { type: "system", id: null },
}));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => true),
  onSampleDataOnly: vi.fn(async () => false),
}));
vi.mock("@/lib/drafts", async (original) => {
  const real = await original<typeof import("@/lib/drafts")>();
  return {
    ...real,
    draftMessage: vi.fn(async (...args: Parameters<typeof real.draftMessage>) => {
      if (fail.draft) {
        fail.draft = false;
        throw new Error("drafting failed");
      }
      return real.draftMessage(...args);
    }),
  };
});

import { DAY_MS } from "@/lib/dates";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { agentStep } from "./run";

// Two runs of one request's agent step, against a real Postgres: each email to the company goes at
// most once, and one that may have gone is passed to a person rather than sent again.
const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("the agent's step, run twice", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const users: string[] = [];
  const merchants: string[] = [];
  const deliver = vi.fn(async (_mail: unknown): Promise<void> => {});
  const notify = vi.fn(async () => undefined);

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    // Real email mode, so each email is a call to `deliver`.
    vi.stubEnv("RESEND_API_KEY", "test");
    vi.stubEnv("EMAIL_FROM", "Jane <agent@jane.test>");
    vi.stubEnv("AGENT_INBOUND_DOMAIN", "reply.jane.test");
  });
  beforeEach(() => {
    deliver.mockReset();
    deliver.mockImplementation(async () => {});
    fail.audit = false;
    fail.draft = false;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.user.deleteMany({ where: { id: { in: users } } });
    await client.merchant.deleteMany({ where: { key: { in: merchants } } });
    await client.$disconnect();
  });

  // An approved request to a company with a support email; the agent's first step not yet run.
  async function approved() {
    const name = `Dbl${Array.from({ length: 12 }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]).join("")}`;
    await client.merchant.create({
      data: { key: name.toLowerCase(), name, supportEmail: `support@${name.toLowerCase()}.test` },
    });
    merchants.push(name.toLowerCase());
    const user = await client.user.create({
      data: { email: `double-${crypto.randomUUID()}@example.com` },
    });
    users.push(user.id);
    const finding = await client.finding.create({
      data: {
        userId: user.id,
        type: "duplicate_charge",
        key: crypto.randomUUID(),
        title: `Charged twice at ${name}`,
        annualSavingsCents: 2_000,
        amountCents: 2_000,
        confidence: "medium",
        evidence: { merchant: name, charges: [] } as Prisma.InputJsonObject,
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

  const step = (userId: string, actionId: string, now = new Date()) =>
    agentStep(userId, actionId, { client, now, send: deliver, notify });
  const reload = (id: string) => client.action.findUniqueOrThrow({ where: { id } });
  const sentRows = (actionId: string) =>
    client.agentMessage.count({ where: { actionId, direction: "outbound" } });

  it("sends the first email once when a second run starts while the first is sending", async () => {
    const { userId, actionId } = await approved();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    deliver.mockImplementationOnce(async () => gate);

    const first = step(userId, actionId);
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    const second = await step(userId, actionId);
    release();

    expect(await first).toBe("sent");
    expect(second).toBe("waiting");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(await sentRows(actionId)).toBe(1);
  });

  it("sends the first email once when the two runs start together", async () => {
    const { userId, actionId } = await approved();
    const results = await Promise.all([step(userId, actionId), step(userId, actionId)]);
    expect(results.sort()).toEqual(["sent", "waiting"]);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("passes the request to a person, not a second email, when something fails after delivery", async () => {
    const { userId, actionId } = await approved();
    fail.audit = true;
    expect(await step(userId, actionId)).toBe("handed_off");
    // The job's retry, or a second job: nothing more goes.
    expect(await step(userId, actionId)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(await reload(actionId)).toMatchObject({
      agentState: "handed_off",
      status: "queued",
      handoffReason: expect.stringContaining("may or may not have gone"),
    });
  });

  it("passes the request to a person when the mail provider fails, since it may have sent", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      throw new Error("timed out");
    });
    expect(await step(userId, actionId)).toBe("handed_off");
    expect(await step(userId, actionId)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("gives the claim back when it fails before the email goes, so a retry sends it once", async () => {
    const { userId, actionId } = await approved();
    const before = await reload(actionId);
    fail.draft = true;
    await expect(step(userId, actionId)).rejects.toThrow("drafting failed");
    expect(deliver).not.toHaveBeenCalled();
    expect(await reload(actionId)).toMatchObject({
      agentState: "working",
      agentNextAt: before.agentNextAt,
    });
    expect(await step(userId, actionId)).toBe("sent");
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("passes on a first email whose run ended mid-send, once the lease is over", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    // What a run killed after its claim leaves: waiting for a reply, with nothing recorded.
    await client.action.update({
      where: { id: actionId },
      data: { agentState: "waiting_reply", agentNextAt: new Date(now.getTime() + 60_000) },
    });
    expect(await step(userId, actionId, now)).toBe("waiting");
    expect(await step(userId, actionId, new Date(now.getTime() + 60 * 60_000))).toBe("handed_off");
    expect(deliver).not.toHaveBeenCalled();
  });

  it("sends a follow-up once, and passes it on when something fails after delivery", async () => {
    const { userId, actionId } = await approved();
    expect(await step(userId, actionId)).toBe("sent");
    const later = new Date(Date.now() + 30 * DAY_MS);

    // Two follow-up runs together: one email.
    const results = await Promise.all([
      step(userId, actionId, later),
      step(userId, actionId, later),
    ]);
    expect(results.sort()).toEqual(["followed_up", "waiting"]);
    expect(deliver).toHaveBeenCalledTimes(2);

    // The next follow-up fails after it went: a person checks, and a retry sends nothing.
    const muchLater = new Date(Date.now() + 60 * DAY_MS);
    fail.audit = true;
    expect(await step(userId, actionId, muchLater)).toBe("handed_off");
    expect(await step(userId, actionId, muchLater)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(3);
  });
});

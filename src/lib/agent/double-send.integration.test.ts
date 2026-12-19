import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

// What a test turns on: an audit row that fails once the email has gone, a draft that fails before
// it goes (after `beforeDraftFails` has run), a hand-off that fails once, or sample data only.
const fail = vi.hoisted(() => ({
  audit: false,
  draft: false,
  beforeDraftFails: null as null | (() => Promise<unknown>),
  handOff: false,
  sampleData: false,
}));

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
  onSampleDataOnly: vi.fn(async () => fail.sampleData),
}));
vi.mock("@/lib/drafts", async (original) => {
  const real = await original<typeof import("@/lib/drafts")>();
  return {
    ...real,
    draftMessage: vi.fn(async (...args: Parameters<typeof real.draftMessage>) => {
      if (fail.draft) {
        fail.draft = false;
        await fail.beforeDraftFails?.();
        throw new Error("drafting failed");
      }
      return real.draftMessage(...args);
    }),
  };
});
vi.mock("./action", async (original) => {
  const real = await original<typeof import("./action")>();
  return {
    ...real,
    handOff: vi.fn(async (...args: Parameters<typeof real.handOff>) => {
      if (fail.handOff) {
        fail.handOff = false;
        throw new Error("database blip");
      }
      return real.handOff(...args);
    }),
  };
});

import { JOB_STUCK_MINUTES } from "@/config/jobs";
import { DAY_MS } from "@/lib/dates";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { listQueue } from "@/lib/concierge";
import { recordDecision } from "@/lib/decisions";
import { EmailSendError } from "@/lib/email";
import { runDueJobs, runJob, type Handlers } from "@/lib/jobs";
import { sendAgentMail, type OutgoingMail } from "./mail";
import { agentStep, runAgentFollowUps } from "./run";

// Two runs of one request's agent step, against a real Postgres: each email to the company goes at
// most once, and one that may have gone is passed to a person rather than sent again.
const url = process.env.TEST_DATABASE_URL;
const ADMIN = { id: "admin_1", email: "team@example.com" };
const LEASE_MS = JOB_STUCK_MINUTES * 60_000;
const MAY_HAVE_GONE = "may already have emailed";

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
    Object.assign(fail, {
      audit: false,
      draft: false,
      beforeDraftFails: null,
      handOff: false,
      sampleData: false,
    });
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
  const inTeamQueue = async (actionId: string) =>
    (await listQueue(ADMIN, { type: null, status: null }, { client })).some(
      (a) => a.id === actionId,
    );

  it("sends the first email once when a second run starts while the first is sending", async () => {
    const { userId, actionId } = await approved();
    let entered!: () => void;
    const delivering = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    deliver.mockImplementationOnce(async () => {
      entered();
      await gate;
    });

    const first = step(userId, actionId);
    await delivering;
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
    const action = await reload(actionId);
    expect(action).toMatchObject({ agentState: "handed_off", status: "queued" });
    expect(action.handoffReason).toContain(MAY_HAVE_GONE);
    expect(await inTeamQueue(actionId)).toBe(true);
  });

  it("passes the request to a person when the mail provider may have sent it (a timeout)", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      throw new EmailSendError("Resend did not answer: timed out", true);
    });
    expect(await step(userId, actionId)).toBe("handed_off");
    expect(await step(userId, actionId)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
  });

  it.each([
    ["Resend refused it (a 4xx)", new EmailSendError("Resend rejected the email (422)", false)],
    ["email is paused", new EmailSendError("Email is paused (KILL_EMAIL)", false)],
    [
      "the sender isn't set up",
      new EmailSendError("RESEND_API_KEY and EMAIL_FROM must be set", false),
    ],
    ["agent email isn't set up", new EmailSendError("Agent email isn't set up", false)],
  ])("gives the claim back when the email certainly didn't go: %s", async (_why, error) => {
    const { userId, actionId } = await approved();
    const before = await reload(actionId);
    deliver.mockImplementationOnce(async () => {
      throw error;
    });
    await expect(step(userId, actionId)).rejects.toBe(error);
    expect(await reload(actionId)).toMatchObject({
      agentState: "working",
      agentNextAt: before.agentNextAt,
      handoffReason: null,
    });
    expect(await step(userId, actionId)).toBe("sent");
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(await sentRows(actionId)).toBe(1);
  });

  it("passes the request to a person when the send fails with an error nobody classified", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      throw new Error("something unexpected");
    });
    expect(await step(userId, actionId)).toBe("handed_off");
    expect(await step(userId, actionId)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
  });

  describe("through AgentMail (EMAIL_PROVIDER=agentmail, fetch stubbed)", () => {
    const fetchMock = vi.fn();
    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal("fetch", fetchMock);
      vi.stubEnv("EMAIL_PROVIDER", "agentmail");
      vi.stubEnv("AGENTMAIL_API_KEY", "am_test_key");
      vi.stubEnv("AGENTMAIL_INBOX_ID", "jane-agent@agentmail.to");
      deliver.mockImplementation((m) => sendAgentMail(m as OutgoingMail));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.stubEnv("EMAIL_PROVIDER", "");
    });

    it.each([
      [
        "a timeout",
        () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
      ],
      ["a 503", () => Promise.resolve(new Response("upstream down", { status: 503 }))],
    ])(
      "passes the request to a person on %s, since AgentMail may have sent it",
      async (_w, answer) => {
        const { userId, actionId } = await approved();
        fetchMock.mockImplementationOnce(answer);
        expect(await step(userId, actionId)).toBe("handed_off");
        expect(await step(userId, actionId)).toBe("skipped");
        expect(deliver).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
      },
    );

    it("gives the claim back on a 422, and the retry sends once", async () => {
      const { userId, actionId } = await approved();
      fetchMock.mockResolvedValueOnce(new Response("bad address", { status: 422 }));
      await expect(step(userId, actionId)).rejects.toThrow("AgentMail rejected the email (422)");
      expect((await reload(actionId)).agentState).toBe("working");
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ message_id: "msg_1" }), { status: 200 }),
      );
      expect(await step(userId, actionId)).toBe("sent");
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(await sentRows(actionId)).toBe(1);
    });

    it("gives the claim back when email is paused, and nothing is requested", async () => {
      const { userId, actionId } = await approved();
      vi.stubEnv("KILL_EMAIL", "1");
      await expect(step(userId, actionId)).rejects.toThrow("KILL_EMAIL");
      vi.stubEnv("KILL_EMAIL", "");
      expect((await reload(actionId)).agentState).toBe("working");
      expect(fetchMock).not.toHaveBeenCalled();
    });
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

  it("gives back only its own claim: a team takeover in between stays", async () => {
    const { userId, actionId } = await approved();
    fail.draft = true;
    fail.beforeDraftFails = () =>
      client.action.update({
        where: { id: actionId },
        data: { agentState: "handed_off", agentNextAt: null, status: "queued" },
      });
    await expect(step(userId, actionId)).rejects.toThrow("drafting failed");
    expect(await reload(actionId)).toMatchObject({ agentState: "handed_off", agentNextAt: null });
    expect(await step(userId, actionId)).toBe("skipped");
    expect(deliver).not.toHaveBeenCalled();
  });

  it("doesn't undo a takeover that lands while the first email is sending", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      await client.action.update({
        where: { id: actionId },
        data: { agentState: "handed_off", agentNextAt: null, status: "queued" },
      });
    });
    expect(await step(userId, actionId)).toBe("sent");
    expect(await reload(actionId)).toMatchObject({ agentState: "handed_off", status: "queued" });
  });

  it("passes on a first email whose run ended mid-send, once the lease is over", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    // What a run killed after its claim leaves: waiting for a reply, nothing recorded.
    await client.action.update({
      where: { id: actionId },
      data: { agentState: "waiting_reply", agentNextAt: new Date(now.getTime() + LEASE_MS) },
    });
    expect(await step(userId, actionId, new Date(now.getTime() + LEASE_MS - 60_000))).toBe(
      "waiting",
    );
    expect(await inTeamQueue(actionId)).toBe(false);
    expect(await step(userId, actionId, new Date(now.getTime() + LEASE_MS + 60_000))).toBe(
      "handed_off",
    );
    expect(deliver).not.toHaveBeenCalled();
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
    expect(await inTeamQueue(actionId)).toBe(true);
  });

  it("never strands a claim: a timeout, then a failed hand-off, still ends with a person", async () => {
    const { userId, actionId } = await approved();
    const t0 = new Date();
    const handlers: Handlers = {
      agent_step: (payload) =>
        agentStep(payload.userId!, payload.actionId as string, {
          client,
          now: clock,
          send: deliver,
          notify,
        }),
    };
    let clock = t0;
    deliver.mockImplementationOnce(async () => {
      throw new EmailSendError("Resend did not answer: timed out", true);
    });
    fail.handOff = true;
    const job = await client.job.findFirstOrThrow({
      where: { kind: "agent_step", payload: { path: ["actionId"], equals: actionId } },
    });
    expect(await runJob(job.id, { client, now: clock, handlers })).toBe("retried");

    // The retry meets the claim's lease and ends its job.
    clock = new Date(t0.getTime() + 5 * 60_000);
    expect(await runDueJobs({ client, now: clock, handlers, userIds: [userId] })).toMatchObject({
      done: 1,
    });
    expect(
      await client.job.count({
        where: {
          kind: "agent_step",
          status: "queued",
          payload: { path: ["actionId"], equals: actionId },
        },
      }),
    ).toBe(0);

    // The daily sweep finds it once the lease is over.
    await runAgentFollowUps({
      client,
      now: new Date(t0.getTime() + LEASE_MS + 60_000),
      userIds: [userId],
    });
    const action = await reload(actionId);
    expect(action).toMatchObject({ agentState: "handed_off", status: "queued" });
    expect(action.handoffReason).toContain(MAY_HAVE_GONE);
    expect(await inTeamQueue(actionId)).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("on sample data, a failure after writing says so plainly, never that a company may have mail", async () => {
    const { userId, actionId } = await approved();
    fail.sampleData = true;
    fail.audit = true;
    expect(await step(userId, actionId)).toBe("handed_off");
    const action = await reload(actionId);
    expect(action.handoffReason).toContain("sample");
    expect(action.handoffReason).not.toContain(MAY_HAVE_GONE);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("on sample data, a failure before writing gives the claim back and the retry writes", async () => {
    const { userId, actionId } = await approved();
    fail.sampleData = true;
    fail.draft = true;
    await expect(step(userId, actionId)).rejects.toThrow("drafting failed");
    expect((await reload(actionId)).agentState).toBe("working");
    expect(await step(userId, actionId)).toBe("sent");
    expect(await sentRows(actionId)).toBe(1);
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

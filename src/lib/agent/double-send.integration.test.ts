import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

// What a test turns on: an audit row that fails once the email has gone, a draft that fails before
// it goes (after `beforeDraftFails` has run), a hand-off that fails once, sample data only, and
// the rest below.
const fail = vi.hoisted(() => ({
  audit: false,
  draft: false,
  beforeDraftFails: null as null | (() => Promise<unknown>),
  handOff: false,
  sampleData: false,
  // The outbound row's save fails once (after the email was handed over).
  record: false,
  // Real data now: the step stops working the demo bank's request.
  realData: false,
  // Runs that wait for each other after loading the action, so both load before either claims.
  together: null as null | { runs: number; waiting: (() => void)[] },
  // The "agent_message_sent" analytics row, or the status update after a sent email, fails once.
  track: false,
  setStatus: false,
  // The last action loaded, and one to hand back on the next load instead (an older read).
  lastLoaded: null as unknown,
  replay: null as unknown,
  // handOff writes its timeline note, then fails (at its audit row).
  handOffAfterNote: false,
}));

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({
  track: vi.fn(async (_userId: unknown, name: string) => {
    if (name === "agent_message_sent" && fail.track) {
      fail.track = false;
      throw new Error("analytics_events is down");
    }
  }),
}));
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
  conciergeMode: vi.fn(async () => !fail.realData),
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
    loadAction: vi.fn(async (...args: Parameters<typeof real.loadAction>) => {
      if (fail.replay) {
        const older = fail.replay as Awaited<ReturnType<typeof real.loadAction>>;
        fail.replay = null;
        return older;
      }
      const action = await real.loadAction(...args);
      fail.lastLoaded = action;
      const together = fail.together;
      if (together) {
        await new Promise<void>((resolve) => {
          together.waiting.push(resolve);
          if (together.waiting.length === together.runs) together.waiting.forEach((go) => go());
        });
      }
      return action;
    }),
    setStatus: vi.fn(async (...args: Parameters<typeof real.setStatus>) => {
      if (fail.setStatus) {
        fail.setStatus = false;
        throw new Error("findings update failed");
      }
      return real.setStatus(...args);
    }),
    record: vi.fn(async (...args: Parameters<typeof real.record>) => {
      if (fail.record && args[2].direction === "outbound") {
        fail.record = false;
        throw new Error("agent_messages insert failed");
      }
      return real.record(...args);
    }),
    handOff: vi.fn(async (...args: Parameters<typeof real.handOff>) => {
      if (fail.handOffAfterNote) {
        fail.handOffAfterNote = false;
        const [userId, action, reason, options] = args;
        await real.note(userId, action.id, real.handOffNote(userId, reason), options.client);
        throw new Error("audit_log is down");
      }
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
import { runJob, type Handlers } from "@/lib/jobs";
import { sendAgentMail, type OutgoingMail } from "./mail";
import { agentStep, resumeForMerchant, runAgentFollowUps } from "./run";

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
  let network: ReturnType<typeof vi.fn<(url: unknown, init?: unknown) => Promise<Response>>>;
  // What Resend answers when the sweep's own (default) sender is meant to succeed.
  const resendAccepts = () =>
    network.mockResolvedValueOnce(new Response(JSON.stringify({ id: "re_1" }), { status: 200 }));
  const notes = (actionId: string, words: string) =>
    client.agentMessage.count({
      where: { actionId, direction: "note", body: { contains: words } },
    });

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
      record: false,
      realData: false,
      together: null,
      track: false,
      setStatus: false,
      lastLoaded: null,
      replay: null,
      handOffAfterNote: false,
    });
    // Real email settings are stubbed, so no path here may reach a real mail provider.
    network = vi.fn(async (_url: unknown, _init?: unknown): Promise<Response> => {
      throw new Error("No network in this test");
    });
    vi.stubGlobal("fetch", network);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await client.user.deleteMany({ where: { id: { in: users } } });
    await client.merchant.deleteMany({ where: { key: { in: merchants } } });
    await client.$disconnect();
  });

  // An approved request to a company with a support email; the agent's first step not yet run.
  async function approved({ id }: { id?: string } = {}) {
    const name = `Dbl${Array.from({ length: 12 }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]).join("")}`;
    await client.merchant.create({
      data: { key: name.toLowerCase(), name, supportEmail: `support@${name.toLowerCase()}.test` },
    });
    merchants.push(name.toLowerCase());
    const user = await client.user.create({
      data: { ...(id ? { id } : {}), email: `double-${crypto.randomUUID()}@example.com` },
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
    return { userId: user.id, actionId: actionId!, name };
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

  // What a run killed after its first-email claim leaves: waiting for a reply, nothing recorded.
  async function killedMidSend(actionId: string, now: Date) {
    await client.action.update({
      where: { id: actionId },
      data: { agentState: "waiting_reply", agentNextAt: new Date(now.getTime() + LEASE_MS) },
    });
  }
  const afterLease = (now: Date) => new Date(now.getTime() + LEASE_MS + 60_000);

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
    // Both load the action before either claims it.
    fail.together = { runs: 2, waiting: [] };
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
      vi.stubEnv("EMAIL_PROVIDER", "");
    });

    it.each([
      [
        "a timeout",
        () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")),
      ],
      ["a failed request", () => Promise.reject(new TypeError("fetch failed"))],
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

  it("a timeout, then a failed hand-off record, still leaves the request with a person and says why", async () => {
    const { actionId } = await approved();
    const handlers: Handlers = {
      agent_step: (payload) =>
        agentStep(payload.userId!, payload.actionId as string, { client, send: deliver, notify }),
    };
    deliver.mockImplementationOnce(async () => {
      throw new EmailSendError("Resend did not answer: timed out", true);
    });
    fail.handOff = true;
    const job = await client.job.findFirstOrThrow({
      where: { kind: "agent_step", payload: { path: ["actionId"], equals: actionId } },
    });
    // The hand-off's own write lands before its records fail, so the job ends there.
    expect(await runJob(job.id, { client, handlers })).toBe("done");
    const action = await reload(actionId);
    expect(action).toMatchObject({ agentState: "handed_off", status: "queued" });
    expect(action.handoffReason).toContain(MAY_HAVE_GONE);
    expect(await inTeamQueue(actionId)).toBe(true);
    expect(await notes(actionId, MAY_HAVE_GONE)).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("the daily sweep rescues a stranded first-email claim with no job left to come back", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    // The run died after its claim, on its job's last attempt: nothing is queued for it.
    await killedMidSend(actionId, now);
    await client.job.updateMany({
      where: { kind: "agent_step", payload: { path: ["actionId"], equals: actionId } },
      data: { status: "failed" },
    });
    await runAgentFollowUps({ client, now: afterLease(now), userIds: [userId] });
    const action = await reload(actionId);
    expect(action).toMatchObject({ agentState: "handed_off", status: "queued" });
    expect(action.handoffReason).toContain(MAY_HAVE_GONE);
    expect(await inTeamQueue(actionId)).toBe(true);
    expect(network).not.toHaveBeenCalled();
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

  it("a stranded claim stays 'may have gone' when the support email is then cleared, so re-adding it sends nothing", async () => {
    const { userId, actionId, name } = await approved();
    const now = new Date();
    await killedMidSend(actionId, now);
    await client.merchant.update({
      where: { key: name.toLowerCase() },
      data: { supportEmail: null },
    });
    expect(await step(userId, actionId, afterLease(now))).toBe("handed_off");
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);

    // The team adds the address back: the request isn't picked up again, so no second email.
    await client.merchant.update({
      where: { key: name.toLowerCase() },
      data: { supportEmail: `support@${name.toLowerCase()}.test` },
    });
    await resumeForMerchant(name, { client });
    expect(await reload(actionId)).toMatchObject({ agentState: "handed_off" });
    expect(await step(userId, actionId, afterLease(now))).toBe("skipped");
    expect(deliver).not.toHaveBeenCalled();
  });

  it("a second run inside the lease waits, even with the support email cleared", async () => {
    const { userId, actionId, name } = await approved();
    const now = new Date();
    await killedMidSend(actionId, now);
    await client.merchant.update({
      where: { key: name.toLowerCase() },
      data: { supportEmail: null },
    });
    expect(await step(userId, actionId, new Date(now.getTime() + 60_000))).toBe("waiting");
    expect(await reload(actionId)).toMatchObject({
      agentState: "waiting_reply",
      handoffReason: null,
    });
  });

  it("a stranded claim keeps 'may have gone' when the account now has real data", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    await killedMidSend(actionId, now);
    fail.realData = true;
    expect(await step(userId, actionId, afterLease(now))).toBe("handed_off");
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
  });

  it("a stranded claim keeps 'may have gone' when the company only cancels from its own page", async () => {
    const { userId, actionId, name } = await approved();
    const now = new Date();
    await client.action.update({ where: { id: actionId }, data: { type: "cancel_subscription" } });
    await client.merchant.update({
      where: { key: name.toLowerCase() },
      data: { supportEmail: null, cancelUrl: `https://${name.toLowerCase()}.test/cancel` },
    });
    await killedMidSend(actionId, now);
    expect(await step(userId, actionId, afterLease(now))).toBe("handed_off");
    const action = await reload(actionId);
    expect(action.handoffReason).toContain(MAY_HAVE_GONE);
    expect(action.selfServiceUrl).toBeNull();
  });

  it("on sample data, a stranded claim is tried again in the same run, with no new job", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    const job = await client.job.findFirstOrThrow({
      where: { kind: "agent_step", payload: { path: ["actionId"], equals: actionId } },
    });
    await killedMidSend(actionId, now);
    fail.sampleData = true;
    const handlers: Handlers = {
      agent_step: (payload) =>
        agentStep(payload.userId!, payload.actionId as string, {
          client,
          now: afterLease(now),
          send: deliver,
          notify,
        }),
    };
    // The stuck job's rerun: it judges the claim and writes, in one run and one mode.
    expect(await runJob(job.id, { client, now: afterLease(now), handlers })).toBe("done");
    expect(await reload(actionId)).toMatchObject({
      agentState: "waiting_reply",
      handoffReason: null,
    });
    expect(await sentRows(actionId)).toBe(1);
    expect(
      await client.job.count({
        where: {
          kind: "agent_step",
          status: "queued",
          payload: { path: ["actionId"], equals: actionId },
        },
      }),
    ).toBe(0);
    // Real data again later: no job is left to write to the real company.
    fail.sampleData = false;
    expect(await step(userId, actionId, afterLease(now))).toBe("waiting");
    expect(deliver).not.toHaveBeenCalled();
  });

  it("passes the first email to a person when saving it fails after delivery", async () => {
    const { userId, actionId } = await approved();
    fail.record = true;
    expect(await step(userId, actionId)).toBe("handed_off");
    expect(await step(userId, actionId)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
  });

  it("passes a follow-up to a person when saving it fails after delivery", async () => {
    const { userId, actionId } = await approved();
    expect(await step(userId, actionId)).toBe("sent");
    const later = new Date(Date.now() + 30 * DAY_MS);
    fail.record = true;
    expect(await step(userId, actionId, later)).toBe("handed_off");
    expect(await step(userId, actionId, later)).toBe("skipped");
    expect(deliver).toHaveBeenCalledTimes(2);
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
  });

  it("on sample data, a failed save gives the claim back and the retry writes once", async () => {
    const { userId, actionId } = await approved();
    fail.sampleData = true;
    fail.record = true;
    await expect(step(userId, actionId)).rejects.toThrow("agent_messages insert failed");
    expect((await reload(actionId)).agentState).toBe("working");
    expect(await step(userId, actionId)).toBe("sent");
    expect(await sentRows(actionId)).toBe(1);
  });

  it("a failure after delivery doesn't undo a team member who took the request meanwhile", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      await client.action.update({
        where: { id: actionId },
        data: { agentState: "handed_off", agentNextAt: null, status: "in_progress" },
      });
    });
    fail.audit = true;
    expect(await step(userId, actionId)).toBe("skipped");
    expect(await notes(actionId, "already moved on")).toBe(1);
    expect(await reload(actionId)).toMatchObject({
      agentState: "handed_off",
      status: "in_progress",
    });
  });

  it("a failure after delivery doesn't reopen a request a reply closed meanwhile", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      await client.action.update({
        where: { id: actionId },
        data: {
          agentState: "finished",
          agentNextAt: null,
          status: "done",
          completedAt: new Date(),
        },
      });
    });
    fail.audit = true;
    expect(await step(userId, actionId)).toBe("skipped");
    expect(await notes(actionId, "already moved on")).toBe(1);
    expect(await notes(actionId, MAY_HAVE_GONE)).toBe(0);
    expect(await reload(actionId)).toMatchObject({ agentState: "finished", status: "done" });
  });

  it("a failed analytics row after the first email isn't a failed send", async () => {
    const { userId, actionId } = await approved();
    fail.track = true;
    expect(await step(userId, actionId)).toBe("sent");
    expect(await reload(actionId)).toMatchObject({
      agentState: "waiting_reply",
      status: "in_progress",
      handoffReason: null,
    });
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("a failed status update after the first email still leaves it in progress, and the follow-up comes", async () => {
    const { userId, actionId } = await approved();
    fail.setStatus = true;
    expect(await step(userId, actionId)).toBe("sent");
    const action = await reload(actionId);
    expect(action).toMatchObject({
      agentState: "waiting_reply",
      status: "in_progress",
      handoffReason: null,
    });
    expect(action.startedAt).not.toBeNull();
    // The daily sweep sends the follow-up once it's due (through the default sender).
    resendAccepts();
    await runAgentFollowUps({ client, now: new Date(Date.now() + 30 * DAY_MS), userIds: [userId] });
    expect(network).toHaveBeenCalledTimes(1);
    expect(await sentRows(actionId)).toBe(2);
  });

  it("a first email saved but never marked in progress gets its follow-ups, and the sweep sees it", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    // A run killed between saving the first email and its own update.
    await client.agentMessage.create({
      data: {
        userId,
        actionId,
        direction: "outbound",
        toAddress: "support@example.test",
        fromAddress: "Jane <agent@jane.test>",
        subject: "Request",
        body: "Hello",
      },
    });
    await client.action.update({
      where: { id: actionId },
      data: {
        agentState: "waiting_reply",
        status: "queued",
        agentNextAt: new Date(now.getTime() + LEASE_MS),
      },
    });
    expect((await reload(actionId)).startedAt).toBeNull();
    expect(await step(userId, actionId, afterLease(now))).toBe("followed_up");
    expect(await reload(actionId)).toMatchObject({
      status: "in_progress",
      startedAt: expect.any(Date),
    });
    resendAccepts();
    await runAgentFollowUps({
      client,
      now: new Date(now.getTime() + 30 * DAY_MS),
      userIds: [userId],
    });
    expect(await sentRows(actionId)).toBe(3);
  });

  it("two runs meeting one stale claim hand it off once, with one note", async () => {
    const { userId, actionId } = await approved();
    const now = new Date();
    await killedMidSend(actionId, now);
    fail.together = { runs: 2, waiting: [] };
    const results = await Promise.all([
      step(userId, actionId, afterLease(now)),
      step(userId, actionId, afterLease(now)),
    ]);
    expect(results.sort()).toEqual(["handed_off", "skipped"]);
    expect(await notes(actionId, MAY_HAVE_GONE)).toBe(1);
    expect(await notes(actionId, "already moved on")).toBe(0);
  });

  describe("with agent email off", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SIMULATED_AGENT", "");
      vi.stubEnv("RESEND_API_KEY", "");
    });
    afterEach(() => {
      vi.stubEnv("NODE_ENV", "test");
      vi.stubEnv("RESEND_API_KEY", "test");
    });

    it("a stranded claim still says it may have gone", async () => {
      const { userId, actionId } = await approved();
      const now = new Date();
      await killedMidSend(actionId, now);
      expect(await step(userId, actionId, afterLease(now))).toBe("handed_off");
      expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);
    });

    it("a live claim waits", async () => {
      const { userId, actionId } = await approved();
      const now = new Date();
      await killedMidSend(actionId, now);
      expect(await step(userId, actionId, new Date(now.getTime() + 60_000))).toBe("waiting");
      expect(await reload(actionId)).toMatchObject({
        agentState: "waiting_reply",
        handoffReason: null,
      });
    });
  });

  it("a run on an older read can't overwrite another run's claim, so re-adding a support email sends nothing", async () => {
    const { userId, actionId, name } = await approved();
    let entered!: () => void;
    const delivering = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    deliver.mockImplementationOnce(async () => {
      entered();
      await gate;
      throw new EmailSendError("Resend did not answer: timed out", true);
    });
    const first = step(userId, actionId);
    await delivering;
    const olderRead = fail.lastLoaded;

    // The team clears the support email; a second run on the read from before the claim.
    await client.merchant.update({
      where: { key: name.toLowerCase() },
      data: { supportEmail: null },
    });
    fail.replay = olderRead;
    expect(await step(userId, actionId)).toBe("skipped");
    expect((await reload(actionId)).agentState).toBe("waiting_reply");

    release();
    expect(await first).toBe("handed_off");
    expect((await reload(actionId)).handoffReason).toContain(MAY_HAVE_GONE);

    await client.merchant.update({
      where: { key: name.toLowerCase() },
      data: { supportEmail: `support@${name.toLowerCase()}.test` },
    });
    await resumeForMerchant(name, { client });
    expect((await reload(actionId)).agentState).toBe("handed_off");
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("a hand-off whose note landed before its records failed writes the note once", async () => {
    const { userId, actionId } = await approved();
    deliver.mockImplementationOnce(async () => {
      throw new EmailSendError("Resend did not answer: timed out", true);
    });
    fail.handOffAfterNote = true;
    expect(await step(userId, actionId)).toBe("handed_off");
    expect(await notes(actionId, MAY_HAVE_GONE)).toBe(1);
  });

  it("a sample trial person's hand-off note never promises the team, even when its records fail", async () => {
    const { userId, actionId } = await approved({ id: `trial_${crypto.randomUUID()}` });
    fail.handOff = true;
    fail.audit = true;
    expect(await step(userId, actionId)).toBe("handed_off");
    expect(await notes(actionId, "This is as far as Jane goes with sample data")).toBe(1);
    expect(await notes(actionId, "Passed to our team")).toBe(0);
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

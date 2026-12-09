import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type FindingType, type Prisma } from "@/generated/prisma/client";

const mail = vi.hoisted(() => ({ mode: "email" as "simulated" | "email" }));
// A process lost for good: what it would have logged next is never written.
const lost = vi.hoisted(() => ({ on: false }));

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
vi.mock("@/lib/case/log", async (original) => {
  const real = await original<typeof import("@/lib/case/log")>();
  return {
    ...real,
    advanceCase: (...args: Parameters<typeof real.advanceCase>) => {
      if (lost.on && args[2].type === "send_failed") throw new Error("the process was lost");
      return real.advanceCase(...args);
    },
  };
});

import { JOB_MAX_ATTEMPTS } from "@/config/jobs";
import { findingOfType } from "@/lib/__fixtures__/findings";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { replay } from "@/lib/case/replay";
import { recordDecision } from "@/lib/decisions";
import { EmailSendError } from "@/lib/email";
import type { JobPayload } from "@/lib/jobs";
import { agentStep } from "./run";
import { executeSend } from "./send";
import type { OutgoingMail } from "./mail";

// An email whose answer never came back: the provider has it, the case doesn't say so. A retry must
// not send a second one, and the case must not be lost, whichever provider and however long after,
// against a real, migrated Postgres. The providers are stand-ins that keep what they were sent.

const url = process.env.TEST_DATABASE_URL;
const HOUR = 60 * 60 * 1000;

describe.runIf(url)("an email that may have gone out", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const merchantKeys: string[] = [];
  const notify = vi.fn(async () => undefined);

  // What each provider has been given.
  const mailbox: { to: string; tag?: string; idempotencyKey?: string }[] = [];
  // Resend: the same key is the same email (inside its 24 hours; the tests' clocks are the caller's).
  const resend = vi.fn(async (m: OutgoingMail) => {
    if (m.idempotencyKey && mailbox.some((x) => x.idempotencyKey === m.idempotencyKey)) return;
    mailbox.push({ to: m.to, tag: m.tag, idempotencyKey: m.idempotencyKey });
  });
  // AgentMail: no key, every send is an email.
  const agentmail = vi.fn(async (m: OutgoingMail) => {
    mailbox.push({ to: m.to, tag: m.tag });
  });
  // The accepted email, then no answer: the process is lost before it can say so.
  const accepted = (provider: typeof resend) =>
    vi.fn(async (m: OutgoingMail) => {
      await provider(m);
      throw new EmailSendError("no answer", true);
    });
  // A provider's own list: has what it was sent, found by the tag.
  const lookup = vi.fn(async (l: { tag: string; to: string }) =>
    mailbox.some((x) => x.tag === l.tag && x.to === l.to),
  );
  const empty = vi.fn(async () => false);

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    mail.mode = "email";
    lost.on = false;
    mailbox.length = 0;
    for (const fn of [resend, agentmail, lookup, empty]) fn.mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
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

  const jobs = (actionId: string) =>
    client.job.findMany({
      where: { kind: "agent_send", payload: { path: ["actionId"], equals: actionId } },
      orderBy: { createdAt: "asc" },
    });
  const row = (id: string) => client.action.findUniqueOrThrow({ where: { id } });
  const types = async (actionId: string) =>
    (await client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } })).map(
      (e) => e.type,
    );
  const emails = (actionId: string) =>
    client.agentMessage.count({ where: { actionId, direction: "outbound" } });

  // The log still adds up to the case's row, with nothing in it that could not have happened.
  async function replays(actionId: string) {
    const events = await client.caseEvent.findMany({ where: { actionId } });
    const { state, refused } = replay(events);
    const action = await row(actionId);
    expect(refused).toEqual([]);
    expect(state).toEqual({ status: action.status, agent: action.agentState });
  }

  // The first try: the provider takes the email and the process is lost before the case says so.
  async function lostAfterSending(provider: "resend" | "agentmail") {
    vi.stubEnv("EMAIL_PROVIDER", provider);
    const one = await approved();
    lost.on = true;
    await expect(
      agentStep(one.userId, one.actionId, {
        client,
        notify,
        send: accepted(provider === "resend" ? resend : agentmail),
      }),
    ).rejects.toThrow("the process was lost");
    lost.on = false;
    expect(mailbox).toHaveLength(1);
    expect(await types(one.actionId)).toEqual(["started", "request_due", "send_started"]);
    const [job] = await jobs(one.actionId);
    return { ...one, payload: job!.payload as unknown as JobPayload };
  }

  const retry = (
    one: { userId: string; payload: JobPayload },
    hoursLater: number,
    provider: typeof resend,
    ask: typeof lookup,
  ) =>
    executeSend(
      one.payload,
      { attempts: 2, maxAttempts: JOB_MAX_ATTEMPTS },
      {
        client,
        notify,
        now: new Date(Date.now() + hoursLater * HOUR),
        send: provider,
        lookup: ask,
      },
    );

  describe("Resend, whose key is good for 24 hours", () => {
    it("is sent again with the key inside them, and the provider makes it one email", async () => {
      const one = await lostAfterSending("resend");
      expect(await retry(one, 1, resend, lookup)).toBe("sent");
      expect(lookup).not.toHaveBeenCalled();
      expect(resend.mock.calls.map((c) => c[0].idempotencyKey)).toEqual([
        `agent:${one.payload.key}`,
        `agent:${one.payload.key}`,
      ]);
      expect(mailbox).toHaveLength(1);
      expect(await emails(one.actionId)).toBe(1);
      expect(await row(one.actionId)).toMatchObject({ agentState: "waiting_reply" });
      await replays(one.actionId);
    });

    it("is looked up outside them, and recorded without a second send when the provider has it", async () => {
      const one = await lostAfterSending("resend");
      expect(await retry(one, 25, resend, lookup)).toBe("sent");
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(lookup.mock.calls[0]![0]).toMatchObject({ via: "resend", to: mailbox[0]!.to });
      expect(resend).toHaveBeenCalledTimes(1);
      expect(mailbox).toHaveLength(1);
      expect(await emails(one.actionId)).toBe(1);
      expect(await row(one.actionId)).toMatchObject({ agentState: "waiting_reply" });
      expect(await types(one.actionId)).toContain("request_sent");
      await replays(one.actionId);
    });

    it("goes to a person outside them when the provider can't say, and sends nothing more", async () => {
      const one = await lostAfterSending("resend");
      expect(await retry(one, 25, resend, empty)).toBe("handed_off");
      expect(resend).toHaveBeenCalledTimes(1);
      expect(mailbox).toHaveLength(1);
      expect(await row(one.actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
      expect((await row(one.actionId)).handoffReason).toContain("may or may not have gone out");
      const events = await client.caseEvent.findMany({
        where: { actionId: one.actionId },
        orderBy: { seq: "asc" },
      });
      expect(events.at(-1)).toMatchObject({ type: "handed_off", payload: { why: "send_unknown" } });
      await replays(one.actionId);
    });
  });

  describe("AgentMail, which takes no key", () => {
    it.each([1, 25])(
      "asks the provider %i hours later, and records it without a second send when it has it",
      async (hours) => {
        const one = await lostAfterSending("agentmail");
        expect(await retry(one, hours, agentmail, lookup)).toBe("sent");
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(lookup.mock.calls[0]![0]).toMatchObject({ via: "agentmail" });
        expect(agentmail).toHaveBeenCalledTimes(1);
        expect(mailbox).toHaveLength(1);
        expect(await emails(one.actionId)).toBe(1);
        expect(await row(one.actionId)).toMatchObject({ agentState: "waiting_reply" });
        await replays(one.actionId);
      },
    );

    it.each([1, 25])(
      "goes to a person %i hours later when the provider can't say",
      async (hours) => {
        const one = await lostAfterSending("agentmail");
        expect(await retry(one, hours, agentmail, empty)).toBe("handed_off");
        expect(agentmail).toHaveBeenCalledTimes(1);
        expect(mailbox).toHaveLength(1);
        expect(await row(one.actionId)).toMatchObject({
          status: "queued",
          agentState: "handed_off",
        });
        expect((await types(one.actionId)).filter((t) => t === "send_started")).toHaveLength(1);
        await replays(one.actionId);
      },
    );

    it("asks after a try that may have gone out without being lost for good", async () => {
      vi.stubEnv("EMAIL_PROVIDER", "agentmail");
      const { userId, actionId } = await approved();
      await expect(
        agentStep(userId, actionId, { client, notify, send: accepted(agentmail) }),
      ).rejects.toThrow("no answer");
      expect(await types(actionId)).toEqual([
        "started",
        "request_due",
        "send_started",
        "send_failed",
      ]);
      const [job] = await jobs(actionId);
      const payload = job!.payload as unknown as JobPayload;
      expect(await retry({ userId, payload }, 0, agentmail, lookup)).toBe("sent");
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(mailbox).toHaveLength(1);
      await replays(actionId);
    });

    it("sends again, without asking, after the provider's plain no", async () => {
      vi.stubEnv("EMAIL_PROVIDER", "agentmail");
      const { userId, actionId } = await approved();
      const refuses = vi.fn(async () => {
        throw new EmailSendError("AgentMail rejected the email (422)", false);
      });
      await expect(agentStep(userId, actionId, { client, notify, send: refuses })).rejects.toThrow(
        "rejected",
      );
      // One line for the failure, not two.
      expect(await types(actionId)).toEqual([
        "started",
        "request_due",
        "send_started",
        "send_failed",
      ]);
      const [job] = await jobs(actionId);
      const payload = job!.payload as unknown as JobPayload;
      expect(await retry({ userId, payload }, 0, agentmail, lookup)).toBe("sent");
      expect(lookup).not.toHaveBeenCalled();
      expect(mailbox).toHaveLength(1);
      expect(await types(actionId)).toEqual([
        "started",
        "request_due",
        "send_started",
        "send_failed",
        "send_started",
        "request_sent",
      ]);
      await replays(actionId);
    });
  });

  it("marks a follow-up the same way, and asks before sending it again", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "agentmail");
    const { userId, actionId } = await approved();
    await agentStep(userId, actionId, { client, notify, send: agentmail });
    expect(mailbox).toHaveLength(1);
    lost.on = true;
    const later = new Date(Date.now() + 4 * 24 * HOUR);
    await expect(
      agentStep(userId, actionId, { client, now: later, notify, send: accepted(agentmail) }),
    ).rejects.toThrow("the process was lost");
    lost.on = false;
    expect(mailbox).toHaveLength(2);
    const [, followUp] = await jobs(actionId);
    const payload = followUp!.payload as unknown as JobPayload;
    expect(await retry({ userId, payload }, 4 * 24 + 1, agentmail, empty)).toBe("handed_off");
    expect(mailbox).toHaveLength(2);
    expect(await row(actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
    expect((await types(actionId)).filter((t) => t === "send_started")).toHaveLength(2);
    await replays(actionId);
  });
});

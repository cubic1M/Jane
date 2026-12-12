import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type FindingType, type Prisma } from "@/generated/prisma/client";

const world = vi.hoisted(() => ({
  mail: "simulated" as "simulated" | "email" | "off",
  sampleData: true,
  messageFails: false,
  callsOff: false,
  nothingDrafted: false,
}));

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => world.sampleData),
  onSampleDataOnly: vi.fn(async () => false),
}));
vi.mock("@/lib/agent/mail", async (original) => ({
  ...(await original<typeof import("@/lib/agent/mail")>()),
  mailMode: () => world.mail,
}));
vi.mock("@/lib/voice/provider", async (original) => {
  const real = await original<typeof import("@/lib/voice/provider")>();
  return {
    ...real,
    callMode: (...args: Parameters<typeof real.callMode>) =>
      world.callsOff ? ("off" as const) : real.callMode(...args),
  };
});
vi.mock("@/lib/drafts", async (original) => {
  const real = await original<typeof import("@/lib/drafts")>();
  return {
    ...real,
    draftMessage: (...args: Parameters<typeof real.draftMessage>) =>
      world.nothingDrafted ? Promise.resolve(null) : real.draftMessage(...args),
  };
});
// So a message can be made to fail its check.
vi.mock("@/lib/guardrails", async (original) => {
  const real = await original<typeof import("@/lib/guardrails")>();
  return {
    ...real,
    checkGuardrails: (...args: Parameters<typeof real.checkGuardrails>) =>
      world.messageFails
        ? { ok: false as const, issues: ["investment_advice" as const] }
        : real.checkGuardrails(...args),
  };
});

import { AGENT_MAX_FOLLOW_UPS } from "@/config/agent";
import { JOB_MAX_ATTEMPTS } from "@/config/jobs";
import { findingOfType } from "@/lib/__fixtures__/findings";
import { loadAction } from "@/lib/agent/action";
import { readReply, readReplyByRules } from "@/lib/agent/read-reply";
import { confirmRefunds } from "@/lib/agent/refund-check";
import {
  agentStep,
  answerCompany,
  confirmCancellations,
  handleReply,
  markSelfCancelled,
  readTakenReply,
  startAgent,
} from "@/lib/agent/run";
import { executeSend } from "@/lib/agent/send";
import { markBeforeSending } from "@/lib/agent/send-mark";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { confirmSwitches, startSwitch } from "@/lib/agent/switch";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { changeActionStatus } from "@/lib/concierge";
import { recordDecision as approveCard } from "@/lib/decisions";
import { EmailSendError } from "@/lib/email";
import { acceptShop } from "@/lib/insurance/accept";
import { demoPartner } from "@/lib/insurance/demo-partner";
import { ensureDemoPolicies } from "@/lib/insurance/profile";
import { reshopPerson } from "@/lib/insurance/shop";
import { confirmInsuranceSwitches, startInsuranceSwitch } from "@/lib/insurance/switch";
import type { JobPayload } from "@/lib/jobs";
import { answerOffer, handleCallResult } from "@/lib/voice/calls";
import type { CallResult } from "@/lib/voice/provider";
import { checkResults } from "@/lib/worked";
import { assertDecision, isChoiceEvent, type Decision, type Option } from "./decisions";
import { decisionChecks } from "./invariants";

// Every place the agent chooses, driven against a real database: each event that is a choice comes
// with exactly one record of it, holding what else could have been done, and nothing in a record is
// words anyone wrote.

const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
const ADMIN = { id: "admin_1", email: "team@example.com" };

describe.runIf(url)("what the agent chose, as it goes", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const merchantKeys: string[] = [];
  const notify = vi.fn(async () => undefined);
  const deliver = vi.fn(async (): Promise<void> => undefined);
  const read = vi.fn((reply: { subject: string; body: string }) =>
    Promise.resolve(readReplyByRules(reply.body)),
  );

  beforeEach(() => {
    world.mail = "simulated";
    world.sampleData = true;
    world.messageFails = false;
    world.callsOff = false;
    world.nothingDrafted = false;
    deliver.mockReset();
    read.mockReset();
    read.mockImplementation((r) => Promise.resolve(readReplyByRules(r.body)));
  });
  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.merchant.deleteMany({ where: { key: { in: merchantKeys } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  async function person(data: Partial<Prisma.UserCreateInput> = {}) {
    const user = await client.user.create({
      data: { email: `decided-${crypto.randomUUID()}@example.com`, name: "Alex Rivera", ...data },
    });
    created.push(user.id);
    return user.id;
  }

  const account = (userId: string, mask?: string) =>
    client.account.create({
      data: {
        userId,
        source: "csv",
        name: "Checking",
        type: "depository",
        subtype: "checking",
        mask,
      },
    });

  async function approve(
    userId: string,
    type: FindingType = "duplicate_charge",
    {
      evidence,
      options,
    }: { evidence?: Record<string, unknown>; options?: Record<string, unknown> } = {},
  ) {
    const f = findingOfType(type);
    const finding = await client.finding.create({
      data: {
        userId,
        type: f.type,
        key: `${f.key}-${crypto.randomUUID()}`,
        title: f.title,
        annualSavingsCents: f.annualSavingsCents,
        amountCents: f.amountCents,
        confidence: f.confidence,
        evidence: (evidence ?? f.evidence) as Prisma.InputJsonObject,
      },
      select: CARD_SELECT,
    });
    const { actionId } = await approveCard(
      userId,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client },
    );
    if (options) {
      await client.decision.updateMany({
        where: { action: { id: actionId! } },
        data: { options: options as Prisma.InputJsonObject },
      });
    }
    return actionId!;
  }

  async function started(type?: FindingType, over?: Parameters<typeof approve>[2]) {
    const userId = await person();
    return { userId, actionId: await approve(userId, type, over) };
  }

  const step = (userId: string, actionId: string, now?: Date) =>
    agentStep(userId, actionId, { client, notify, send: deliver, now });

  async function sent(type?: FindingType, over?: Parameters<typeof approve>[2]) {
    const one = await started(type, over);
    await step(one.userId, one.actionId);
    return one;
  }

  // A company of the test's own: letters only, so its name survives normalizing.
  async function company(data: { supportEmail?: boolean; cancelUrl?: boolean } = {}) {
    const letters = Array.from(
      crypto.getRandomValues(new Uint8Array(14)),
      (n) => "abcdefghijklmnopqrstuvwxyz"[n % 26],
    ).join("");
    const name = `Decided${letters}`;
    const key = name.toLowerCase();
    merchantKeys.push(key);
    await client.merchant.create({
      data: {
        key,
        name,
        ...(data.supportEmail ? { supportEmail: `help@${key}.example` } : {}),
        ...(data.cancelUrl ? { cancelUrl: `https://${key}.example/cancel` } : {}),
      },
    });
    return name;
  }

  const at = (merchant: string, type: FindingType = "duplicate_charge") => ({
    evidence: { ...(findingOfType(type).evidence as object), merchant },
  });

  // A request ready to be emailed to a company with a support address.
  async function emailed() {
    world.mail = "email";
    const one = await started("duplicate_charge", at(await company({ supportEmail: true })));
    await step(one.userId, one.actionId);
    return one;
  }

  const row = (actionId: string) => client.action.findUniqueOrThrow({ where: { id: actionId } });

  async function reply(
    actionId: string,
    body: string,
    over: { from?: string; verified?: boolean } = {},
    reader: typeof readReply = read,
  ) {
    const action = await row(actionId);
    const { toAddress } = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    return handleReply(
      `reply+${action.replyToken}@agent.jane.test`,
      { from: toAddress, subject: "Re: your request", body, verified: true, ...over },
      { client, read: reader, notify, send: deliver },
    );
  }

  const says = (kind: Parameters<typeof simulatedBody>[0]) =>
    simulatedBody(kind, "request_refund", "Target");

  const records = (actionId: string) =>
    client.caseDecision.findMany({ where: { actionId }, orderBy: { seq: "asc" } });

  // What holds of any case, whatever it did: a record for each choice and none for a plain fact,
  // numbered without gaps, each choosing one of its open options. Then each record in short:
  // [event it led to, point, chosen, who decided].
  async function chose(actionId: string) {
    const [events, decisions] = await Promise.all([
      client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } }),
      records(actionId),
    ]);
    for (const event of events) {
      expect(
        decisions.filter((d) => d.eventSeq === event.seq),
        `the records of event ${event.seq}, ${event.type}`,
      ).toHaveLength(isChoiceEvent(event.type) ? 1 : 0);
    }
    expect(decisions.map((d) => d.seq)).toEqual(decisions.map((_, i) => i + 1));
    for (const d of decisions) {
      assertDecision({ ...d, by: d.decidedBy } as unknown as Decision);
    }
    return decisions.map((d) => [
      events.find((e) => e.seq === d.eventSeq)?.type ?? null,
      d.point,
      d.chosen,
      d.decidedBy,
    ]);
  }

  const last = async (actionId: string) => {
    const d = (await records(actionId)).at(-1)!;
    return {
      point: d.point,
      chosen: d.chosen,
      by: d.decidedBy,
      why: d.why as string[],
      facts: d.facts as Record<string, unknown>,
      ruledOut: Object.fromEntries(
        (d.options as Option[]).filter((o) => !o.open).map((o) => [o.code, o.blockedBy]),
      ),
      ai: d.ai as Record<string, unknown> | null,
    };
  };

  const TOOK = ["started", "take_on", "start_now", "code"];
  const WROTE = [
    TOOK,
    ["request_due", "next_step", "email", "code"],
    ["request_sent", "message_check", "send", "code"],
  ];

  it("takes a case on, writes to the company and says what else it could have done", async () => {
    const { actionId } = await sent();
    expect(await chose(actionId)).toEqual(WROTE);
    const step = (await records(actionId))[1]!;
    expect(step.options).toEqual([
      { code: "email", open: true, blockedBy: null },
      { code: "own_cancel", open: false, blockedBy: "does_not_apply" },
      { code: "switch", open: false, blockedBy: "no_switch_chosen" },
      { code: "insurance_switch", open: false, blockedBy: "no_switch_chosen" },
      { code: "call", open: false, blockedBy: "not_a_phone_request" },
      { code: "team", open: false, blockedBy: "jane_can_do_it" },
    ]);
  });

  it("holds a yes given outside the app back, and says why", async () => {
    const userId = await person();
    const actionId = await approve(userId, "insurance_reshop");
    await startAgent(userId, actionId, { client, source: "link" });
    expect(await last(actionId)).toMatchObject({
      point: "take_on",
      chosen: "hold",
      ruledOut: { start_now: "approved_outside_app" },
      facts: { approvedFrom: "link", holdHours: 1 },
    });
  });

  it.each([
    ["done", says("done"), "done"],
    ["refused", says("refused"), "refused"],
    ["needs_person", says("needs_person"), "needs_person"],
    ["unclear", "We received your message and opened ticket A.", "unclear"],
    [
      "a secret asked for",
      "Please reply with your account password so we can look.",
      "never_share",
    ],
    ["a question for the person", says("needs_info"), "ask"],
    ["a question Jane can answer", "Could you confirm the email address on the account?", "answer"],
  ])("records how a reply was read: %s", async (_, body, chosen) => {
    const { actionId } = await sent();
    await reply(actionId, body);
    expect(await chose(actionId)).toEqual([
      ...WROTE,
      ["reply_taken", "incoming", "take", "code"],
      ["reply_read", "reading", chosen, "code"],
    ]);
    const reading = await last(actionId);
    expect(reading.why).toContain("read_by_word_rules");
    expect(reading.why).toContain("ai_off");
    expect(reading.ai).toBeNull();
  });

  it("says which rule ruled answering out", async () => {
    const { actionId } = await sent();
    await reply(actionId, "Please reply with your account password so we can look.");
    expect((await last(actionId)).ruledOut).toMatchObject({
      answer: "asked_for_a_secret",
      ask: "asked_for_a_secret",
      done: "they_asked_a_question",
    });
  });

  // Claude, stood in for: what it answers, as the real reader gets it.
  const claude = (text: string) => ({
    messages: {
      create: vi.fn(async () => ({
        stop_reason: "end_turn",
        usage: { input_tokens: 412, output_tokens: 38 },
        content: [{ type: "text", text }],
      })),
    },
  });
  const readingWith =
    (text: string): typeof readReply =>
    (mail) =>
      readReply(mail, { client: () => claude(text) as never });

  it("says the AI read it, with its model, time, tokens and checks, and none of its words", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    try {
      const { actionId } = await sent();
      await reply(
        actionId,
        "All sorted.",
        {},
        readingWith(
          JSON.stringify({ outcome: "done", summary: "They refunded it.", question: "" }),
        ),
      );
      const d = await last(actionId);
      expect(d).toMatchObject({ point: "reading", chosen: "done", by: "ai" });
      expect(d.why).toContain("read_by_ai");
      expect(d.ai).toMatchObject({
        model: expect.stringMatching(/^claude-/),
        inputTokens: 412,
        outputTokens: 38,
        passed: ["answered", "readable", "known_outcome"],
        failed: [],
        used: true,
      });
      expect(d.ai!.ms).toEqual(expect.any(Number));
      expect(JSON.stringify(d)).not.toContain("refunded it");
    } finally {
      vi.stubEnv("ANTHROPIC_API_KEY", "");
    }
  });

  it("says a rule in code decided when the AI's answer couldn't be used", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    try {
      const { actionId } = await sent();
      await reply(actionId, says("refused"), {}, readingWith("not json"));
      const d = await last(actionId);
      expect(d).toMatchObject({ chosen: "refused", by: "code" });
      expect(d.why).toContain("ai_answer_not_used");
      expect(d.ai).toMatchObject({ used: false, failed: ["readable"] });
    } finally {
      vi.stubEnv("ANTHROPIC_API_KEY", "");
    }
  });

  it("records a reply kept unread, and why it wasn't taken", async () => {
    const { actionId } = await sent();
    await reply(actionId, says("done"), { verified: false });
    expect(await last(actionId)).toMatchObject({
      chosen: "keep",
      ruledOut: { take: "unverified" },
      facts: { verified: false, fromTheCompany: true },
    });
    await reply(actionId, says("done"), { from: "someone@else.example" });
    expect((await last(actionId)).ruledOut).toEqual({ take: "other_sender" });
    await reply(actionId, says("done"));
    await reply(actionId, says("refused"));
    expect((await last(actionId)).ruledOut).toEqual({ take: "not_waiting" });
    await chose(actionId);
  });

  it("records the person's own answer as theirs", async () => {
    const { userId, actionId } = await sent();
    await reply(actionId, says("needs_info"));
    await answerCompany(userId, actionId, "The last 4 digits are 4821.", { client, send: deliver });
    expect((await chose(actionId)).at(-1)).toEqual([
      "answer_given",
      "owner_answer",
      "answer",
      "owner",
    ]);
    expect(JSON.stringify(await records(actionId))).not.toMatch(/4821|Target|@/);
  });

  it("records an answer not sent because the account has real data now", async () => {
    const { userId, actionId } = await sent();
    await reply(actionId, says("needs_info"));
    world.sampleData = false;
    await expect(
      answerCompany(userId, actionId, "The last 4 digits are 4821.", { client, send: deliver }),
    ).rejects.toThrow("didn't send");
    expect(await last(actionId)).toMatchObject({
      point: "account_check",
      chosen: "team",
      ruledOut: { send: "real_account" },
    });
    await chose(actionId);
  });

  it("records each follow-up, the mark before each email, and giving up", async () => {
    const { userId, actionId } = await emailed();
    for (let i = 1; i <= AGENT_MAX_FOLLOW_UPS + 1; i++) {
      await step(userId, actionId, new Date(Date.now() + i * 4 * DAY));
    }
    const told = await chose(actionId);
    const followUp = [
      ["follow_up_due", "timer", "follow_up", "code"],
      ["send_started", "send_mark", "send", "code"],
    ];
    expect(told).toEqual([
      TOOK,
      ["request_due", "next_step", "email", "code"],
      ["send_started", "send_mark", "send", "code"],
      ["request_sent", "message_check", "send", "code"],
      ...Array.from({ length: AGENT_MAX_FOLLOW_UPS }, () => followUp).flat(),
      ["follow_up_due", "timer", "team", "code"],
    ]);
    expect(await last(actionId)).toMatchObject({
      ruledOut: { follow_up: "follow_ups_spent" },
      facts: { sentSoFar: AGENT_MAX_FOLLOW_UPS, limit: AGENT_MAX_FOLLOW_UPS },
    });
  });

  // The send job of a case, run as the queue would.
  async function runSend(
    actionId: string,
    { attempts = 2, lookup = async () => false, now = new Date(Date.now() + 2 * DAY) } = {},
  ) {
    const job = await client.job.findFirstOrThrow({
      where: { kind: "agent_send", payload: { path: ["actionId"], equals: actionId } },
      orderBy: { createdAt: "desc" },
    });
    return executeSend(
      job.payload as JobPayload,
      { attempts, maxAttempts: JOB_MAX_ATTEMPTS },
      { client, now, notify, send: deliver, lookup },
    );
  }

  // An email whose try ended without saying whether it went.
  async function inDoubt() {
    world.mail = "email";
    const one = await started("duplicate_charge", at(await company({ supportEmail: true })));
    deliver.mockRejectedValueOnce(new EmailSendError("lost", true));
    await expect(step(one.userId, one.actionId)).rejects.toThrow("lost");
    return one;
  }

  it("records asking a person when an email may have gone and nobody can say", async () => {
    const { actionId } = await inDoubt();
    await runSend(actionId, { lookup: async () => false });
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      point: "send_mark",
      chosen: "ask_a_person",
      why: ["send_unknown", "provider_cannot_find_it"],
      ruledOut: { send: "may_have_gone", record: "provider_cannot_find_it" },
    });
  });

  it("records not sending again when the provider has it, a choice no event comes of", async () => {
    const { actionId } = await inDoubt();
    await runSend(actionId, { lookup: async () => true });
    const told = await chose(actionId);
    expect(told).toContainEqual([null, "send_mark", "record", "code"]);
    expect(told.at(-1)).toEqual(["request_sent", "message_check", "send", "code"]);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("records a queued email the case no longer calls for", async () => {
    const { actionId } = await inDoubt();
    await changeActionStatus(
      ADMIN,
      actionId,
      {
        status: "in_progress",
        assignee: null,
        notes: null,
        userTodo: null,
        failureReason: null,
        minutesSpent: null,
      },
      { client, notify },
    );
    expect((await chose(actionId)).at(-1)).toEqual([
      "team_changed",
      "team_status",
      "in_progress",
      "team",
    ]);
    await runSend(actionId);
    expect(await last(actionId)).toMatchObject({ point: "still_wanted", chosen: "skip" });
    await chose(actionId);
  });

  it("records giving up on an email after the last try", async () => {
    const { actionId } = await inDoubt();
    deliver.mockRejectedValue(new EmailSendError("no", false));
    await runSend(actionId, { attempts: JOB_MAX_ATTEMPTS, now: new Date() });
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      point: "last_try",
      chosen: "team",
      facts: { tries: JOB_MAX_ATTEMPTS, limit: JOB_MAX_ATTEMPTS },
    });
  });

  it("records a detail that is gone by the time the answer goes", async () => {
    world.mail = "email";
    const userId = await person();
    const checking = await account(userId, "4821");
    const merchant = await company({ supportEmail: true });
    const actionId = await approve(userId, "duplicate_charge", {
      evidence: { ...(at(merchant).evidence as object), accountId: checking.id },
    });
    await step(userId, actionId);
    deliver.mockRejectedValueOnce(new EmailSendError("no", false));
    await reply(actionId, "Please send the last 4 digits of the card.");
    await client.account.update({ where: { id: checking.id }, data: { mask: null } });
    await runSend(actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      point: "answer_check",
      chosen: "team",
      facts: { factsAsked: ["card_last4"] },
    });
  });

  it("records giving up on a reply that couldn't be read", async () => {
    const { userId, actionId } = await sent();
    read.mockRejectedValue(new Error("reader down"));
    await expect(reply(actionId, says("done"))).rejects.toThrow("reader down");
    const job = await client.job.findFirstOrThrow({
      where: { kind: "agent_reply", payload: { path: ["actionId"], equals: actionId } },
    });
    await readTakenReply(
      { ...(job.payload as JobPayload), userId },
      { attempts: JOB_MAX_ATTEMPTS, maxAttempts: JOB_MAX_ATTEMPTS },
      { client, read, notify },
    );
    const told = await chose(actionId);
    expect(told).toContainEqual(["reply_taken", "incoming", "take", "code"]);
    expect(await last(actionId)).toMatchObject({ point: "reading_failed", chosen: "team" });
  });

  it.each([
    ["real_account", { sampleData: false }, "duplicate_charge", undefined],
    ["email_off", { mail: "off" }, "duplicate_charge", undefined],
    ["dispute", {}, "duplicate_charge", { options: { method: "dispute" } }],
    ["no_company", {}, "duplicate_charge", { evidence: {} }],
  ] as const)(
    "records why a case went to the team at the start: %s",
    async (why, set, type, over) => {
      const userId = await person();
      const actionId = await approve(userId, type, over as never);
      if (why === "dispute") {
        await client.action.update({ where: { id: actionId }, data: { type: "request_refund" } });
      }
      Object.assign(world, set);
      await step(userId, actionId);
      await chose(actionId);
      const d = await last(actionId);
      expect(d).toMatchObject({ point: "next_step", chosen: "team", why: [why] });
      expect(d.ruledOut.email).toBe(why);
      // The person's own cancel is looked at only later: it wasn't weighed, so it isn't said to be
      // ruled out by this. (For a real account nothing was open at all.)
      expect(d.ruledOut.own_cancel).toBe(why === "real_account" ? why : "not_weighed_yet");
    },
  );

  it("records a company with no support address", async () => {
    world.mail = "email";
    const { userId, actionId } = await started("duplicate_charge", at(await company()));
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      why: ["no_support_email"],
      // It was looked at, and doesn't apply to this request.
      ruledOut: { email: "no_support_email", own_cancel: "does_not_apply" },
    });
  });

  it("records a message that didn't pass its checks, and which check", async () => {
    const { userId, actionId } = await started();
    world.messageFails = true;
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      point: "message_check",
      chosen: "team",
      why: ["message_check"],
      facts: { failedChecks: ["investment_advice"] },
    });
  });

  it("records the watch on a cancellation: waiting, reminding, questioning and confirming", async () => {
    const userId = await person();
    const checking = await account(userId);
    const name = await company({ cancelUrl: true });
    const evidence = {
      ...(findingOfType("subscription_review").evidence as object),
      merchant: name,
    };
    const told = await approve(userId, "subscription_review", { evidence });
    const quiet = await approve(userId, "subscription_review", { evidence });
    await step(userId, told);
    await step(userId, quiet);
    expect(await last(told)).toMatchObject({
      point: "next_step",
      chosen: "own_cancel",
      ruledOut: expect.objectContaining({ email: "cancels_only_from_own_account" }),
    });
    await markSelfCancelled(userId, told, { client });
    const due = (await row(told)).confirmAfter!;
    const later = new Date(due.getTime() + 60 * DAY);
    // Nothing recent to look at: neither is called done.
    await confirmCancellations({ client, now: later, notify, userIds: [userId] });
    expect(await last(quiet)).toMatchObject({
      point: "cancel_watch",
      chosen: "wait",
      why: ["transactions_too_old"],
    });
    const spend = (date: Date, description: string, amountCents: number) =>
      client.transaction.create({
        data: {
          userId,
          accountId: checking.id,
          source: "csv",
          date,
          amountCents,
          description,
          dedupeKey: crypto.randomUUID(),
        },
      });
    await spend(new Date(Date.now() + 2 * DAY), name.toUpperCase(), 1_599);
    const again = new Date(later.getTime() + 8 * DAY);
    await confirmCancellations({ client, now: again, notify, userIds: [userId] });
    expect((await chose(told)).at(-1)).toEqual([
      "cancel_charged",
      "cancel_watch",
      "charged_after_cancel",
      "code",
    ]);
    expect((await chose(quiet)).at(-1)).toEqual([
      "cancel_reminded",
      "cancel_watch",
      "remind",
      "code",
    ]);
    const much = new Date((await row(quiet)).confirmAfter!.getTime() + 90 * DAY);
    await client.transaction.deleteMany({ where: { userId } });
    await spend(much, "SOMETHING ELSE", 500);
    await confirmCancellations({ client, now: much, notify, userIds: [userId] });
    expect((await chose(quiet)).at(-1)).toEqual([
      "cancel_confirmed",
      "cancel_watch",
      "confirmed",
      "code",
    ]);
  });

  it("records a refund counted, and what the saving check found", async () => {
    const CENTS = findingOfType("duplicate_charge").annualSavingsCents!;
    const userId = await person();
    const checking = await account(userId);
    const actionId = await approve(userId, "duplicate_charge", {
      evidence: {
        merchant: "Target",
        accountId: checking.id,
        charges: [
          { date: "2026-10-15", amountCents: CENTS, accountId: checking.id },
          { date: "2026-10-16", amountCents: CENTS, accountId: checking.id },
        ],
        totalCents: CENTS,
      },
    });
    await step(userId, actionId);
    for (const [date, amountCents] of [
      [new Date("2026-10-15"), CENTS],
      [new Date("2026-10-16"), CENTS],
      [new Date(Date.now() + DAY), -CENTS],
    ] as const) {
      await client.transaction.create({
        data: {
          userId,
          accountId: checking.id,
          source: "csv",
          date,
          amountCents,
          description: "TARGET",
          merchantName: "Target",
          dedupeKey: crypto.randomUUID(),
        },
      });
    }
    const now = new Date(Date.now() + 3 * DAY);
    await confirmRefunds(userId, { client, now, notify });
    expect(await last(actionId)).toMatchObject({
      point: "refund_check",
      chosen: "count_and_close",
      facts: { expectedCents: CENTS, cameBackCents: CENTS, credits: 1 },
    });
    await checkResults(userId, { client, now });
    const told = await chose(actionId);
    expect(told.at(-1)).toEqual(["saving_checked", "saving_check", expect.any(String), "code"]);
  });

  const heard = (over: Partial<CallResult>): CallResult => ({
    outcome: "refused",
    transcript: "Provider: no offers.",
    newMonthlyCents: null,
    offer: null,
    ...over,
  });
  const monthly = (findingOfType("bill_negotiation").evidence as { monthlyCents: number })
    .monthlyCents;
  const call = async (actionId: string, result: CallResult) =>
    handleCallResult((await row(actionId)).replyToken!, result, { client, notify });

  it.each([
    ["lowered", heard({ outcome: "lowered", newMonthlyCents: monthly - 500 }), "lowered"],
    ["lowered past belief", heard({ outcome: "lowered", newMonthlyCents: 0 }), "price_check"],
    ["refused", heard({}), "refused"],
    ["nobody picked up", heard({ outcome: "no_answer" }), "no_answer"],
    ["wants the account holder", heard({ outcome: "needs_person" }), "needs_person"],
  ])("records a call and how it was read: %s", async (_, result, chosen) => {
    const { actionId } = await sent("bill_negotiation");
    await call(actionId, result);
    // Delivered twice: recorded once.
    await call(actionId, result);
    expect(await chose(actionId)).toEqual([
      TOOK,
      ["request_sent", "next_step", "call", "code"],
      ["reply_taken", "incoming", "take", "code"],
      ["call_read", "call_reading", chosen, "code"],
    ]);
  });

  it("records a result that came when nothing was waiting for it", async () => {
    const { actionId } = await sent("bill_negotiation");
    await call(actionId, heard({}));
    await call(actionId, heard({ outcome: "no_answer" }));
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({ chosen: "keep", why: ["not_waiting"] });
  });

  it.each([
    [true, "accept"],
    [false, "decline"],
  ])("records an offer and the person's answer to it: %s", async (accept, chosen) => {
    const { userId, actionId } = await sent("bill_negotiation");
    await call(actionId, heard({ outcome: "offer", offer: "a two-year plan" }));
    expect(await last(actionId)).toMatchObject({ point: "call_reading", chosen: "offer" });
    await answerOffer(userId, actionId, accept, { client, notify });
    expect((await chose(actionId)).at(-1)).toEqual([
      "offer_answered",
      "owner_offer",
      chosen,
      "owner",
    ]);
  });

  it("records a call a rule may not start", async () => {
    const { userId, actionId } = await started("bill_negotiation");
    await client.decision.updateMany({
      where: { action: { id: actionId } },
      data: { source: "rule" },
    });
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      chosen: "team",
      why: ["rule_cannot_call"],
      ruledOut: expect.objectContaining({ call: "rule_cannot_call" }),
    });
  });

  it("records a call script that didn't pass", async () => {
    const { userId, actionId } = await started("bill_negotiation");
    world.messageFails = true;
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({ chosen: "team", why: ["script_check"] });
  });

  it("records a switch asked for, seen, and given up on", async () => {
    const userId = await person();
    const checking = await account(userId);
    const options = {
      switchTo: "tier-1",
      switchKind: "tier",
      switchName: "Basic",
      switchProvider: "Streamwise",
      switchMonthlyCents: 799,
      switchFromMonthlyCents: 1_599,
    };
    const open = async () => {
      const actionId = await approve(userId, "subscription_review", {
        ...at("Streamwise", "subscription_review"),
        options,
      });
      await startSwitch(userId, (await loadAction(userId, actionId, client))!, { client, notify });
      return actionId;
    };
    const seen = await open();
    await client.transaction.create({
      data: {
        userId,
        accountId: checking.id,
        source: "csv",
        date: new Date(Date.now() + 2 * DAY),
        amountCents: 799,
        description: "STREAMWISE",
        merchantName: "Streamwise",
        dedupeKey: crypto.randomUUID(),
      },
    });
    await confirmSwitches({ client, now: new Date(Date.now() + 3 * DAY), notify, userId });
    expect(await chose(seen)).toEqual([
      TOOK,
      ["switch_asked", "next_step", "switch", "code"],
      ["switch_confirmed", "switch_watch", "switched", "code"],
    ]);
    await client.transaction.deleteMany({ where: { userId } });
    const unseen = await open();
    await confirmSwitches({ client, now: new Date(Date.now() + 400 * DAY), notify, userId });
    expect((await chose(unseen)).at(-1)).toEqual(["handed_off", "switch_watch", "team", "code"]);
  });

  it.each([
    ["paid", ["switch_confirmed", "switch_watch", "switched", "code"]],
    ["failed", ["handed_off", "switch_watch", "team", "code"]],
    ["no partner", ["handed_off", "next_step", "team", "code"]],
  ])("records an insurance switch: %s", async (how, end) => {
    const NOW = new Date("2026-10-19T16:00:00Z");
    const userId = await person();
    await client.plaidItem.create({
      data: {
        userId,
        plaidItemId: `demo-${crypto.randomUUID()}`,
        accessTokenEncrypted: "v1:unused",
      },
    });
    await client.account.create({
      data: { userId, source: "plaid", name: "Checking", type: "depository", subtype: "checking" },
    });
    await ensureDemoPolicies(userId, { client, now: NOW });
    const [shop] = await reshopPerson(userId, { client, now: NOW });
    const { actionId } = await acceptShop(userId, shop!.id, { client, now: NOW });
    const partner =
      how === "no partner"
        ? null
        : how === "failed"
          ? { ...demoPartner, paymentStatus: async () => "failed" as const }
          : demoPartner;
    await startInsuranceSwitch(userId, (await loadAction(userId, actionId, client))!, {
      client,
      now: NOW,
      notify,
      partner,
    });
    if (how !== "no partner") {
      await confirmInsuranceSwitches({
        client,
        now: new Date("2026-11-20T16:00:00Z"),
        notify,
        userId,
        partner,
      });
    }
    expect((await chose(actionId)).at(-1)).toEqual(end);
  });

  it("records not sending when the case moves on as the email is marked", async () => {
    const { userId, actionId } = await emailed();
    await changeActionStatus(
      ADMIN,
      actionId,
      {
        status: "waiting_on_user",
        assignee: null,
        notes: null,
        userTodo: "Send us the receipt.",
        failureReason: null,
        minutesSpent: null,
      },
      { client, notify },
    );
    const marked = await markBeforeSending(
      userId,
      actionId,
      { key: "another", send: "follow_up", to: "help@example.com" },
      { client, now: new Date() },
    );
    expect(marked).toEqual({ to: "skip" });
    expect(await last(actionId)).toMatchObject({
      point: "send_mark",
      chosen: "skip",
      ruledOut: { send: "case_moved_on" },
    });
    await chose(actionId);
  });

  it("records a request that turns out to need a call", async () => {
    const { userId, actionId } = await started();
    world.nothingDrafted = true;
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      point: "message_check",
      chosen: "team",
      why: ["not_email"],
    });
  });

  it.each([
    ["calls_off", () => ({ callsOff: true })],
    ["no_call_script", () => ({ nothingDrafted: true })],
  ])("records why a call wasn't made: %s", async (why, set) => {
    const { userId, actionId } = await started("bill_negotiation");
    Object.assign(world, set());
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({ point: "next_step", chosen: "team", why: [why] });
  });

  it("records a call that can't be made for want of the bill's price", async () => {
    const { userId, actionId } = await started("bill_negotiation", {
      evidence: { merchant: "Comcast" },
    });
    await step(userId, actionId);
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      why: ["call_facts_missing"],
      facts: { hasPrice: false },
    });
  });

  it("records the first bill from a new provider, which hands the old one to the team", async () => {
    const userId = await person();
    const checking = await account(userId);
    const actionId = await approve(userId, "subscription_review", {
      ...at("Oldcable", "subscription_review"),
      options: {
        switchTo: "plan-1",
        switchKind: "plan",
        switchName: "Fiber",
        switchProvider: "Newfiber",
        switchFromMonthlyCents: 9_000,
      },
    });
    await startSwitch(userId, (await loadAction(userId, actionId, client))!, { client, notify });
    await client.transaction.create({
      data: {
        userId,
        accountId: checking.id,
        source: "csv",
        date: new Date(Date.now() + 2 * DAY),
        amountCents: 6_000,
        description: "NEWFIBER",
        merchantName: "Newfiber",
        dedupeKey: crypto.randomUUID(),
      },
    });
    await confirmSwitches({ client, now: new Date(Date.now() + 3 * DAY), notify, userId });
    await chose(actionId);
    expect(await last(actionId)).toMatchObject({
      point: "switch_watch",
      chosen: "team",
      why: ["switch_new_service"],
    });
  });

  it.each(["policy_gone", "payment_late"])(
    "records an insurance switch that goes to the team: %s",
    async (why) => {
      const NOW = new Date("2026-10-19T16:00:00Z");
      const userId = await person();
      await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `demo-${crypto.randomUUID()}`,
          accessTokenEncrypted: "v1:unused",
        },
      });
      await client.account.create({
        data: {
          userId,
          source: "plaid",
          name: "Checking",
          type: "depository",
          subtype: "checking",
        },
      });
      await ensureDemoPolicies(userId, { client, now: NOW });
      const [shop] = await reshopPerson(userId, { client, now: NOW });
      const { actionId } = await acceptShop(userId, shop!.id, { client, now: NOW });
      if (why === "policy_gone") {
        await client.insurancePolicy.updateMany({ where: { userId }, data: { status: "removed" } });
      }
      const partner = { ...demoPartner, paymentStatus: async () => "pending" as const };
      await startInsuranceSwitch(userId, (await loadAction(userId, actionId, client))!, {
        client,
        now: NOW,
        notify,
        partner,
      });
      if (why === "payment_late") {
        await confirmInsuranceSwitches({
          client,
          now: new Date("2027-03-01T16:00:00Z"),
          notify,
          userId,
          partner,
        });
      }
      await chose(actionId);
      expect(await last(actionId)).toMatchObject({ chosen: "team", why: [why] });
    },
  );

  it("writes nothing when the move it goes with doesn't happen", async () => {
    const { userId, actionId } = await sent();
    const before = await records(actionId);
    // Not due yet: the agent does nothing, and records nothing.
    expect(await step(userId, actionId)).toBe("waiting");
    expect(await records(actionId)).toEqual(before);
  });

  it("doesn't say a yes was given in the app for a follow-up Jane starts itself", async () => {
    const userId = await person();
    const actionId = await approve(userId, "insurance_reshop");
    await startAgent(userId, actionId, { client, source: "auto" });
    expect(await last(actionId)).toMatchObject({
      point: "take_on",
      chosen: "start_now",
      why: ["no_hold_for_this_source"],
      ruledOut: { hold: "no_hold_for_this_source" },
      facts: { approvedFrom: "auto", holdHours: 0 },
    });
    await chose(actionId);
  });

  it("says so when a call said the price came down and gave no price to go on", async () => {
    const { actionId } = await sent("bill_negotiation");
    await call(actionId, heard({ outcome: "lowered", newMonthlyCents: null }));
    expect(await chose(actionId)).toContainEqual(["call_read", "call_reading", "unclear", "code"]);
    const d = await last(actionId);
    expect(d.why).toEqual(["price_missing_or_not_lower"]);
    expect(d.facts).toMatchObject({ heard: "lowered" });
    expect(d.ruledOut.lowered).toBe("price_missing_or_not_lower");
    expect(d.ruledOut.refused).toBe("not_what_was_heard");
  });

  it("makes the rules the decider of what follows a question, whoever read the reply", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    try {
      const { actionId } = await sent();
      await reply(
        actionId,
        "Could you confirm the email address on the account?",
        {},
        readingWith(
          JSON.stringify({
            outcome: "needs_info",
            summary: "They need the email.",
            question: "the email address on the account",
          }),
        ),
      );
      const d = await last(actionId);
      expect(d).toMatchObject({ point: "reading", chosen: "answer", by: "code" });
      // The AI read it: that is on the record, in the reasons and its own part.
      expect(d.why).toContain("read_by_ai");
      expect(d.ai).toMatchObject({ used: true, passed: ["answered", "readable", "known_outcome"] });
      await chose(actionId);
    } finally {
      vi.stubEnv("ANTHROPIC_API_KEY", "");
    }
  });

  // Last: every case above, held to what the health page checks.
  it("leaves every case it ran passing the decision checks", async () => {
    for (const only of created) {
      expect(await decisionChecks({ client, only, now: new Date() })).toEqual({
        unrecorded: [],
        choseRuledOut: [],
        numberGaps: [],
        trimmed: [],
      });
    }
  });
});

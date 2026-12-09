import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient, type FindingType, type Prisma } from "@/generated/prisma/client";

const mail = vi.hoisted(() => ({ mode: "simulated" as "simulated" | "email", queueDown: false }));

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => true),
  onSampleDataOnly: vi.fn(async () => false),
}));
// Real sending, so a send can be made to fail; and a queue that can be down.
vi.mock("@/lib/agent/mail", async (original) => ({
  ...(await original<typeof import("@/lib/agent/mail")>()),
  mailMode: () => mail.mode,
}));
vi.mock("@/lib/jobs", async (original) => {
  const jobs = await original<typeof import("@/lib/jobs")>();
  return {
    ...jobs,
    enqueueJob: vi.fn((...args: Parameters<typeof jobs.enqueueJob>) =>
      mail.queueDown ? Promise.reject(new Error("queue down")) : jobs.enqueueJob(...args),
    ),
  };
});

import { findingOfType } from "@/lib/__fixtures__/findings";
import { confirmRefunds } from "@/lib/agent/refund-check";
import {
  agentStep,
  answerCompany,
  confirmCancellations,
  handleReply,
  markSelfCancelled,
  resumeForMerchant,
  runAgentFollowUps,
  startAgent,
} from "@/lib/agent/run";
import { confirmSwitches, startSwitch } from "@/lib/agent/switch";
import { loadAction } from "@/lib/agent/action";
import { executeSend } from "@/lib/agent/send";
import { simulatedBody } from "@/lib/agent/simulated-company";
import { readReplyByRules } from "@/lib/agent/read-reply";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { changeActionStatus } from "@/lib/concierge";
import { recordDecision } from "@/lib/decisions";
import { acceptShop } from "@/lib/insurance/accept";
import { demoPartner } from "@/lib/insurance/demo-partner";
import { ensureDemoPolicies } from "@/lib/insurance/profile";
import { reshopPerson } from "@/lib/insurance/shop";
import { confirmInsuranceSwitches, startInsuranceSwitch } from "@/lib/insurance/switch";
import { runJob } from "@/lib/jobs";
import { seedSampleWins } from "@/lib/sample-wins";
import { answerOffer, handleCallResult } from "@/lib/voice/calls";
import type { CallResult } from "@/lib/voice/provider";
import { checkResults } from "@/lib/worked";
import { advanceCase } from "./log";
import { replay } from "./replay";

// The proof that the log is complete: every path of the agent is driven against a real database,
// and replaying what each action logged gives exactly the status and agent state on its row, with
// nothing in the log that couldn't have happened where it stands.

const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
const ADMIN = { id: "admin_1", email: "team@example.com" };

describe.runIf(url)("a case's log, replayed", { timeout: 120_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const merchantKeys: string[] = [];
  const notify = vi.fn(async () => undefined);
  const deliver = vi.fn(async () => undefined);
  const read = vi.fn((reply: { subject: string; body: string }) =>
    Promise.resolve(readReplyByRules(reply.body)),
  );

  beforeEach(() => {
    read.mockReset();
    read.mockImplementation((r) => Promise.resolve(readReplyByRules(r.body)));
    deliver.mockReset();
  });
  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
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
      data: { email: `replay-${crypto.randomUUID()}@example.com`, name: "Alex Rivera", ...data },
    });
    created.push(user.id);
    return user.id;
  }

  async function account(userId: string) {
    return client.account.create({
      data: { userId, source: "csv", name: "Checking", type: "depository", subtype: "checking" },
    });
  }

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
    const { actionId } = await recordDecision(
      userId,
      {
        findingId: finding.id,
        choice: "yes",
        cardHash: cardHash(buildCard(finding)),
        ...(options ? { options } : {}),
      },
      { client },
    );
    return actionId!;
  }

  async function started(type?: FindingType, over?: Parameters<typeof approve>[2]) {
    const userId = await person();
    return { userId, actionId: await approve(userId, type, over) };
  }

  async function sent(type?: FindingType, over?: Parameters<typeof approve>[2]) {
    const one = await started(type, over);
    await agentStep(one.userId, one.actionId, { client, notify, send: deliver });
    return one;
  }

  const row = (actionId: string) => client.action.findUniqueOrThrow({ where: { id: actionId } });
  const log = (actionId: string) =>
    client.caseEvent.findMany({ where: { actionId }, orderBy: { seq: "asc" } });

  // The log adds up to the row, and says what is expected.
  async function replays(actionId: string, types: string[]) {
    const [action, events] = await Promise.all([row(actionId), log(actionId)]);
    expect(events.map((e) => e.type)).toEqual(types);
    expect(events.map((e) => e.seq)).toEqual(types.map((_, i) => i + 1));
    expect(replay(events)).toEqual({
      state: { status: action.status, agent: action.agentState },
      refused: [],
    });
    return events;
  }

  async function reply(
    actionId: string,
    body: string,
    over: { from?: string; verified?: boolean } = {},
  ) {
    const action = await row(actionId);
    const { toAddress } = await client.agentMessage.findFirstOrThrow({
      where: { actionId, direction: "outbound" },
    });
    return handleReply(
      `reply+${action.replyToken}@agent.jane.test`,
      { from: toAddress, subject: "Re: your request", body, verified: true, ...over },
      { client, read, notify, send: deliver },
    );
  }

  const says = (kind: Parameters<typeof simulatedBody>[0]) =>
    simulatedBody(kind, "request_refund", "Target");
  const SENT = ["started", "request_due", "request_sent"];
  // The same by email: an email is marked as about to go (src/lib/agent/send-mark.ts).
  const MAILED = ["started", "request_due", "send_started", "request_sent"];
  const CALLED = ["started", "request_sent"];
  const READ = [...SENT, "reply_taken", "reply_read"];

  it.each([
    ["done", says("done")],
    ["refused", says("refused")],
    ["needs_person", says("needs_person")],
    ["unclear", "We received your message and opened ticket A."],
    ["a secret asked for", "Please reply with your account password so we can look."],
  ])("a reply: %s", async (_, body) => {
    const { actionId } = await sent();
    await reply(actionId, body);
    await replays(actionId, READ);
  });

  it("a question for the person, their answer, and the company's yes", async () => {
    const { userId, actionId } = await sent();
    await reply(actionId, says("needs_info"));
    await replays(actionId, READ);
    await answerCompany(userId, actionId, "The last 4 digits are 4821.", { client, send: deliver });
    await reply(actionId, says("done"));
    await replays(actionId, [...READ, "answer_given", "answer_sent", "reply_taken", "reply_read"]);
  });

  it("a question Jane answers itself", async () => {
    const { actionId } = await sent();
    await reply(actionId, "Could you confirm the email address on the account?");
    const events = await replays(actionId, [...READ, "answer_sent"]);
    expect(events[4]!.payload).toMatchObject({ outcome: "needs_info", next: "answer" });
  });

  it("replies kept unread", async () => {
    const { actionId } = await sent();
    await reply(actionId, says("done"), { verified: false });
    await reply(actionId, says("done"), { from: "someone@else.example" });
    await replays(actionId, [...SENT, "reply_kept", "reply_kept"]);
    await reply(actionId, says("done"));
    await reply(actionId, says("refused"));
    const events = await replays(actionId, [
      ...SENT,
      "reply_kept",
      "reply_kept",
      "reply_taken",
      "reply_read",
      "reply_kept",
    ]);
    expect(events.filter((e) => e.type === "reply_kept").map((e) => e.payload)).toMatchObject([
      { why: "unverified" },
      { why: "other_sender" },
      { why: "not_waiting" },
    ]);
  });

  it("nothing heard: follow-ups, one that fails to send, then the team", async () => {
    mail.mode = "email";
    try {
      const { userId, actionId } = await emailable();
      await agentStep(userId, actionId, { client, notify, send: deliver });
      const later = (days: number) => new Date(Date.now() + days * DAY);
      deliver.mockRejectedValueOnce(new Error("mail down"));
      await expect(
        agentStep(userId, actionId, { client, now: later(4), notify, send: deliver }),
      ).rejects.toThrow("mail down");
      // Its job tries again after a wait; a step meanwhile leaves it to the job.
      expect(await agentStep(userId, actionId, { client, now: later(4), notify })).toBe("waiting");
      await retrySend(actionId, later(5));
      await agentStep(userId, actionId, { client, now: later(8), notify, send: deliver });
      await runAgentFollowUps({ client, now: later(12), userIds: [userId] });
      await replays(actionId, [
        ...MAILED,
        "follow_up_due",
        "send_started",
        "send_failed",
        "send_started",
        "follow_up_sent",
        "follow_up_due",
        "send_started",
        "follow_up_sent",
        "follow_up_due",
      ]);
    } finally {
      mail.mode = "simulated";
    }
  });

  // A company of the test's own: letters only, so its name survives normalizing.
  // Runs the send job waiting to try again, as the queue would.
  async function retrySend(actionId: string, now: Date) {
    const job = await client.job.findFirstOrThrow({
      where: {
        kind: "agent_send",
        status: "queued",
        payload: { path: ["actionId"], equals: actionId },
      },
    });
    await runJob(job.id, {
      client,
      now,
      handlers: {
        agent_send: (payload, attempt) =>
          executeSend(payload, attempt, { client, now, notify, send: deliver }),
      },
    });
  }

  function companyName() {
    const letters = Array.from(
      crypto.getRandomValues(new Uint8Array(14)),
      (n) => "abcdefghijklmnopqrstuvwxyz"[n % 26],
    ).join("");
    const name = `Replay${letters}`;
    merchantKeys.push(name.toLowerCase());
    return name;
  }

  const at = (merchant: string) => ({
    evidence: { ...(findingOfType("duplicate_charge").evidence as object), merchant },
  });

  // A request ready to be emailed to a company with a support address.
  async function emailable() {
    const name = companyName();
    await client.merchant.create({
      data: { key: name.toLowerCase(), name, supportEmail: `help@${name.toLowerCase()}.example` },
    });
    return started("duplicate_charge", at(name));
  }

  it("a reply that can't be read, and an answer that can't be sent, are given back", async () => {
    mail.mode = "email";
    try {
      const { userId, actionId } = await emailable();
      await agentStep(userId, actionId, { client, notify, send: deliver });
      read.mockRejectedValueOnce(new Error("reader down"));
      await expect(reply(actionId, says("needs_info"))).rejects.toThrow("reader down");
      await replays(actionId, [...MAILED, "reply_taken", "reply_released"]);
      await reply(actionId, says("needs_info"));
      deliver.mockRejectedValueOnce(new Error("mail down"));
      await expect(
        answerCompany(userId, actionId, "The last 4 digits are 4821.", { client, send: deliver }),
      ).rejects.toThrow("mail down");
      await replays(actionId, [
        ...MAILED,
        "reply_taken",
        "reply_released",
        "reply_taken",
        "reply_read",
        "answer_given",
        "send_started",
        "send_failed",
        "answer_released",
      ]);
    } finally {
      mail.mode = "simulated";
    }
  });

  it("a start whose first step can't be queued leaves nothing behind", async () => {
    const userId = await person();
    mail.queueDown = true;
    const actionId = await approve(userId).catch(() => null);
    mail.queueDown = false;
    const action = await client.action.findFirstOrThrow({ where: { userId } });
    expect(actionId).toBeDefined();
    await replays(action.id, []);
    await startAgent(userId, action.id, { client });
    await replays(action.id, ["started"]);
  });

  it("no support email, then one the team adds", async () => {
    mail.mode = "email";
    const merchant = companyName();
    try {
      const { userId, actionId } = await started("duplicate_charge", at(merchant));
      await agentStep(userId, actionId, { client, notify, send: deliver });
      await replays(actionId, ["started", "handed_off"]);
      await resumeForMerchant(merchant, { client });
      await replays(actionId, ["started", "handed_off", "resumed"]);
    } finally {
      mail.mode = "simulated";
    }
  });

  it("the team takes a case over", async () => {
    const { actionId } = await sent();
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
    await replays(actionId, [...SENT, "team_changed"]);
  });

  it("a company that only cancels from the person's own page, through to no further charge", async () => {
    const userId = await person();
    const checking = await account(userId);
    const name = companyName();
    const key = name.toLowerCase();
    await client.merchant.create({
      data: { key, name, cancelUrl: `https://${key}.example/cancel` },
    });
    const evidence = {
      ...(findingOfType("subscription_review").evidence as object),
      merchant: name,
    };
    const told = await approve(userId, "subscription_review", { evidence });
    const quiet = await approve(userId, "subscription_review", { evidence });
    await agentStep(userId, told, { client, notify });
    await agentStep(userId, quiet, { client, notify });
    await markSelfCancelled(userId, told, { client });
    const due = (await row(told)).confirmAfter!;
    const later = new Date(due.getTime() + 60 * DAY);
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
    // A charge: the one who said they cancelled goes to the team, the other is reminded.
    await spend(new Date(Date.now() + 2 * DAY), key.toUpperCase(), 1_599);
    await confirmCancellations({ client, now: later, notify, userIds: [userId] });
    await replays(told, ["started", "self_cancel_asked", "self_cancel_reported", "cancel_charged"]);
    await replays(quiet, ["started", "self_cancel_asked", "cancel_reminded"]);
    // Then nothing more comes, with the data reaching past the date.
    const much = new Date((await row(quiet)).confirmAfter!.getTime() + 90 * DAY);
    await client.transaction.deleteMany({ where: { userId } });
    await spend(much, "SOMETHING ELSE", 500);
    await confirmCancellations({ client, now: much, notify, userIds: [userId] });
    await replays(quiet, ["started", "self_cancel_asked", "cancel_reminded", "cancel_confirmed"]);
  });

  it("a refund seen in the transactions, then its saving checked", async () => {
    // What the card says the duplicate charge was.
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
    await agentStep(userId, actionId, { client, notify });
    // The two charges the card is about, and the money coming back.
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
    expect(await confirmRefunds(userId, { client, now, notify })).toBe(1);
    await replays(actionId, [...SENT, "refund_seen"]);
    await checkResults(userId, { client, now });
    await replays(actionId, [...SENT, "refund_seen", "saving_checked"]);
    // Nothing new: nothing more is logged.
    await confirmRefunds(userId, { client, now, notify });
    await checkResults(userId, { client, now });
    await replays(actionId, [...SENT, "refund_seen", "saving_checked"]);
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

  it.each([
    ["lowered", heard({ outcome: "lowered", newMonthlyCents: monthly - 500 })],
    ["lowered past belief", heard({ outcome: "lowered", newMonthlyCents: 0 })],
    ["refused", heard({})],
    ["nobody picked up", heard({ outcome: "no_answer" })],
    ["wants the account holder", heard({ outcome: "needs_person" })],
  ])("a call: %s", async (_, result) => {
    const { actionId } = await sent("bill_negotiation");
    await handleCallResult((await row(actionId)).replyToken!, result, { client, notify });
    await handleCallResult((await row(actionId)).replyToken!, result, { client, notify });
    await replays(actionId, [...CALLED, "reply_taken", "call_read"]);
  });

  it.each([true, false])("an offer made on a call, answered %s", async (accept) => {
    const { userId, actionId } = await sent("bill_negotiation");
    await handleCallResult(
      (await row(actionId)).replyToken!,
      heard({ outcome: "offer", offer: "a two-year plan" }),
      { client, notify },
    );
    await answerOffer(userId, actionId, accept, { client, notify });
    await replays(actionId, [...CALLED, "reply_taken", "call_read", "offer_answered"]);
  });

  it("a switch to a cheaper tier, seen or not", async () => {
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
        evidence: {
          ...(findingOfType("subscription_review").evidence as object),
          merchant: "Streamwise",
        },
      });
      await client.decision.updateMany({
        where: { action: { id: actionId } },
        data: { options },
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
    await replays(seen, ["started", "switch_asked", "switch_confirmed"]);
    await client.transaction.deleteMany({ where: { userId } });
    const unseen = await open();
    await confirmSwitches({ client, now: new Date(Date.now() + 400 * DAY), notify, userId });
    await replays(unseen, ["started", "switch_asked", "handed_off"]);
  });

  it.each([
    ["paid", "done"],
    ["failed", "queued"],
    ["no partner", "queued"],
  ])("an insurance switch: %s", async (how, status) => {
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
    expect((await row(actionId)).status).toBe(status);
    await replays(
      actionId,
      how === "paid"
        ? ["started", "switch_bound", "switch_confirmed"]
        : how === "failed"
          ? ["started", "switch_bound", "handed_off"]
          : ["started", "handed_off"],
    );
  });

  it("a sample person's past wins", async () => {
    const userId = await person();
    const wins = await seedSampleWins(userId, "family", { client, anchor: "2026-10-19" });
    const actions = await client.action.findMany({ where: { userId } });
    expect(actions.length).toBeGreaterThan(0);
    expect(wins).toBeGreaterThan(0);
    for (const action of actions) await replays(action.id, ["started", "finished"]);
  });

  it("an action older than its log starts from how it stood", async () => {
    // As the actions already under way will be, the day the log arrives: this kind starts no agent,
    // so nothing is logged, and its row is put where a running one would stand.
    const { userId, actionId } = await started("insurance_reshop");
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
    const events = await replays(actionId, ["reply_kept"]);
    expect(events[0]!.payload).toMatchObject({
      fromStatus: "in_progress",
      fromAgent: "waiting_reply",
    });
  });

  it("gives writers at once the next number each, one at a time", async () => {
    const { userId, actionId } = await sent();
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        advanceCase(
          userId,
          actionId,
          { type: "reply_kept", at: new Date(), messageId: `m${i}`, why: "unverified" },
          {},
          client,
        ),
      ),
    );
    const events = await log(actionId);
    expect(events.map((e) => e.seq)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });

  it("holds no message's words, address or token", async () => {
    const { userId, actionId } = await sent();
    await reply(actionId, says("needs_info"));
    await answerCompany(userId, actionId, "The last 4 digits are 4821.", { client, send: deliver });
    const action = await row(actionId);
    const kept = JSON.stringify((await log(actionId)).map((e) => e.payload));
    expect(kept).not.toContain(action.replyToken);
    expect(kept).not.toMatch(/4821|Target|@|\s/);
  });
});

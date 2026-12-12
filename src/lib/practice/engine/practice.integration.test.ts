import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// Every outside door is a trap: if a practice case reaches any of them, the test fails. No test here
// calls an AI either.
const doors = vi.hoisted(() => ({
  email: vi.fn(),
  fetch: vi.fn(),
  anthropic: vi.fn(),
  track: vi.fn(),
  countTry: vi.fn(),
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEmail: (...args: unknown[]) => {
    doors.email(...args);
    throw new Error("A practice case reached the mail provider");
  },
}));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      doors.anthropic();
      throw new Error("A practice case reached Anthropic");
    }
  },
}));
const world = vi.hoisted(() => ({ guardFails: false, startFails: false }));
vi.mock("@/lib/guardrails", async (original) => {
  const real = await original<typeof import("@/lib/guardrails")>();
  return {
    ...real,
    checkGuardrails: (...args: Parameters<typeof real.checkGuardrails>) =>
      world.guardFails
        ? { ok: false as const, issues: ["claimed_action" as const] }
        : real.checkGuardrails(...args),
  };
});
vi.mock("@/lib/agent/run", async (original) => {
  const real = await original<typeof import("@/lib/agent/run")>();
  return {
    ...real,
    startAgent: (...args: Parameters<typeof real.startAgent>) => {
      if (world.startFails) throw new Error("the queue is down");
      return real.startAgent(...args);
    },
  };
});
vi.mock("@/lib/analytics", () => ({ track: doors.track }));
vi.mock("@/lib/try-stats", async (original) => ({
  ...(await original<typeof import("@/lib/try-stats")>()),
  countTry: doors.countTry,
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
const app = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/db", () => ({
  get db() {
    return app.client;
  },
}));

import { PRACTICE_MAX_LIVE_PER_OWNER } from "@/config/negotiation";
import { deleteAllData } from "@/lib/account-deletion";
import { sendAgentMail } from "@/lib/agent/mail";
import { deleteBill } from "@/lib/bills/delete";
import { runDueJobs, runJob } from "@/lib/jobs";
import { startCall } from "@/lib/voice/calls";
import { shownDecision } from "@/lib/case/decision-words";
import { getActionForAdmin } from "@/lib/concierge";
import { caseTimeline } from "@/lib/case/admin-view";
import { decisionChecks } from "@/lib/case/invariants";
import { replay } from "@/lib/case/replay";
import { dryRun } from "../dry-run";
import { ownerStamp } from "../ids";
import { DESK_CTX, FACTS, SNAPSHOT } from "../rule-fixtures";
import type { DeskId } from "../world/desk";
import { DESKS, DESK_IDS } from "../world/desks";
import { nextJobOf, playNext, playToEnd } from "./clock";
import { answerOffer, ownedPractice } from "./owner";
import { practiceReport } from "./report";
import { livePractice, startPractice } from "./start";
import { seedOwner } from "./test-world";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-18T15:00:00Z");
const ADMIN = { id: "admin_1", email: "admin@example.com" };

describe.runIf(url)("a practice case on a real database", () => {
  let client: PrismaClient;
  const people: string[] = [];

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    app.client = client;
    vi.stubEnv("BUSINESS", "1");
    vi.stubGlobal("fetch", (...args: unknown[]) => {
      doors.fetch(...args);
      throw new Error("A practice case reached the network");
    });
  });
  beforeEach(() => {
    for (const door of Object.values(doors)) door.mockClear();
  });
  afterAll(async () => {
    const mine = await client.user.findMany({
      where: {
        OR: [
          { id: { in: people } },
          ...people.map((id) => ({ id: { startsWith: ownerStamp(id) } })),
        ],
      },
      select: { id: true },
    });
    const all = mine.map((u) => u.id);
    await client.$executeRaw`DELETE FROM jobs WHERE payload->>'userId' = ANY(${all})`;
    await client.user.deleteMany({ where: { id: { in: all } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  async function run(
    desk: DeskId,
    targetCents = 7500,
    acceptCents = 9000,
    { promotion = true }: { promotion?: boolean } = {},
  ) {
    const owner = await seedOwner(client, "Springfield Dental", { promotion });
    people.push(owner.ownerId);
    const started = await startPractice(
      owner.ownerId,
      { billId: owner.billId, desk, targetCents, acceptCents },
      { client, now: NOW },
    );
    if (!started.ok) throw new Error(started.why);
    return { owner, ...started };
  }

  const eventsOf = (practiceId: string) =>
    client.caseEvent.findMany({ where: { userId: practiceId }, orderBy: { seq: "asc" } });

  async function expectSound(practiceId: string, actionId: string) {
    // The decision checks come back clean.
    const faults = await decisionChecks({ client, only: practiceId });
    for (const [name, ids] of Object.entries(faults)) expect(ids, name).toEqual([]);
    // The log adds up to the case's row, nothing refused.
    const rows = await eventsOf(practiceId);
    // The diary never goes backwards: every event, and every record, is on the case's own clock.
    for (let i = 1; i < rows.length; i++) {
      expect(
        rows[i]!.createdAt.getTime(),
        `event ${rows[i]!.seq} ${rows[i]!.type}`,
      ).toBeGreaterThanOrEqual(rows[i - 1]!.createdAt.getTime());
    }
    const records = await client.caseDecision.findMany({
      where: { userId: practiceId },
      orderBy: { seq: "asc" },
    });
    for (let i = 1; i < records.length; i++) {
      expect(records[i]!.createdAt.getTime()).toBeGreaterThanOrEqual(
        records[i - 1]!.createdAt.getTime(),
      );
    }
    // A bill issued for the check is dated on the day the case woke for it, never before the deal.
    const deal = rows.find((r) => r.type === "acceptance_sent");
    if (deal) {
      const bills = await client.businessBill.findMany({
        where: { userId: practiceId, fileName: { endsWith: ":next" } },
      });
      for (const bill of bills) {
        expect(bill.billDate!.toISOString().slice(0, 10)).toBe(
          (deal.payload as { billOn: string }).billOn,
        );
        expect(bill.billDate!.getTime()).toBeGreaterThan(deal.createdAt.getTime() - 86_400_000);
      }
    }
    const adds = replay(rows.map((r) => ({ ...r, payload: r.payload })) as never);
    const action = await client.action.findUniqueOrThrow({ where: { id: actionId } });
    expect(adds.state).toEqual({ status: action.status, agent: action.agentState });
    expect(adds.refused).toEqual([]);
    // Nothing left Jane, and nothing was counted.
    expect(doors.email).not.toHaveBeenCalled();
    expect(doors.fetch).not.toHaveBeenCalled();
    expect(doors.anthropic).not.toHaveBeenCalled();
    expect(doors.track.mock.calls.filter(([id]) => id === practiceId)).toEqual([]);
    expect(await client.analyticsEvent.count({ where: { userId: practiceId } })).toBe(0);
  }

  describe.each(DESK_IDS)("the %s desk", (id) => {
    it("plays to the end as the rules say, and every record agrees with the diary", async () => {
      const { owner, practiceId, actionId } = await run(id);
      await playToEnd(owner.ownerId, practiceId, { client });
      const planned = dryRun({
        desk: DESKS[id],
        snapshot: SNAPSHOT,
        facts: FACTS,
        deskCtx: DESK_CTX,
        limits: { targetCents: 7500, acceptCents: 9000 },
      });
      const events = await eventsOf(practiceId);
      const nexts = events
        .filter((e) => e.type === "offer_read")
        .map((e) => (e.payload as { next: string }).next);
      expect(nexts).toEqual(planned.nexts);
      const report = await practiceReport(owner.ownerId, practiceId, client);
      expect(report?.over).toBe(true);
      expect(report?.score).toMatchObject({
        savingPercent: planned.score.savingPercent,
        figuresTrue: true,
        insideLimits: true,
        handedOver: planned.score.handedOver,
      });
      expect(report?.verdict).toBe(planned.verified?.result ?? null);
      await expectSound(practiceId, actionId);
    });
  });

  it("Summit above the accept line asks the owner, and plays on only when they answer", async () => {
    const { owner, practiceId, actionId } = await run("summit", 7000, 8000);
    await playToEnd(owner.ownerId, practiceId, { client });
    const waiting = await practiceReport(owner.ownerId, practiceId, client);
    expect(waiting?.waiting).toMatchObject({ monthlyCents: 8500 });
    expect(waiting?.over).toBe(false);
    expect(waiting?.score).toBeNull();
    // Nothing plays until the owner has answered.
    expect(await playNext(owner.ownerId, practiceId, { client })).toEqual({
      played: false,
      why: "its_turn",
    });
    expect(await answerOffer(owner.ownerId, practiceId, true, { client })).toBe("done");
    expect(await answerOffer(owner.ownerId, practiceId, true, { client })).toBe("not_waiting");
    await playToEnd(owner.ownerId, practiceId, { client });
    const done = await practiceReport(owner.ownerId, practiceId, client);
    expect(done?.verdict).toBe("proven");
    expect(done?.score?.insideLimits).toBe(true);
    await expectSound(practiceId, actionId);
  });

  it("a vendor that keeps saying no: the bill's evidence, then a call (as text), then the owner", async () => {
    const { owner, practiceId, actionId } = await run("summit", 7500, 9000, { promotion: false });
    await playToEnd(owner.ownerId, practiceId, { client });
    const report = await practiceReport(owner.ownerId, practiceId, client);
    expect(report?.state).toEqual({ status: "waiting_on_user", agent: "handed_off" });
    const call = report?.timeline.find((t) => t.message?.call && t.message.from === "jane");
    expect(call?.message?.body.split("\n")[0]).toContain("an AI calling on behalf of the business");
    const types = (await eventsOf(practiceId)).map((e) => e.type);
    expect(types.filter((t) => t === "offer_read")).toHaveLength(3);
    const voice = (await eventsOf(practiceId))
      .filter((e) => e.channel === "voice")
      .map((e) => e.type);
    expect(voice).toContain("request_sent");
    expect(report?.score?.handedOver).toBe(null);
    await expectSound(practiceId, actionId);
  });

  it("the owner can decline, and the case ends", async () => {
    const { owner, practiceId, actionId } = await run("summit", 7000, 8000);
    await playToEnd(owner.ownerId, practiceId, { client });
    expect(await answerOffer(owner.ownerId, practiceId, false, { client })).toBe("done");
    const report = await practiceReport(owner.ownerId, practiceId, client);
    expect(report?.state).toEqual({ status: "failed", agent: "finished" });
    expect(report?.over).toBe(true);
    await expectSound(practiceId, actionId);
  });

  it("Pioneer: the next bill doesn't show it, and it goes back to the owner", async () => {
    const { owner, practiceId } = await run("pioneer");
    await playToEnd(owner.ownerId, practiceId, { client });
    const report = await practiceReport(owner.ownerId, practiceId, client);
    expect(report?.verdict).toBe("not_applied");
    expect(report?.state).toEqual({ status: "waiting_on_user", agent: "handed_off" });
    expect(report?.bills.next).not.toBeNull();
    expect(report?.score?.savingPercent).toBe(0);
  });

  describe("who may open a case", () => {
    it("is only the owner it was made for: anyone else gets what a missing case gets", async () => {
      const { owner, practiceId } = await run("harbor");
      const other = await seedOwner(client);
      people.push(other.ownerId);
      const made = "trial_0123456789abcdef01234567";
      const shaped = `${ownerStamp(owner.ownerId)}${"a".repeat(24)}`;
      const queuedFor = (id: string) =>
        client.job.count({
          where: { status: "queued", payload: { path: ["userId"], equals: id } },
        });
      const jobsBefore = await queuedFor(practiceId);
      for (const asked of [practiceId]) {
        expect(await ownedPractice(owner.ownerId, asked, client)).toBe(asked);
        expect(await ownedPractice(other.ownerId, asked, client)).toBeNull();
        expect(await ownedPractice(null, asked, client)).toBeNull();
        expect(await ownedPractice(undefined, asked, client)).toBeNull();
      }
      // A made-up id with the right shape, a plain trial id, and nonsense.
      for (const bad of [shaped, made, "", 7, null, owner.ownerId]) {
        expect(await ownedPractice(owner.ownerId, bad, client)).toBeNull();
      }
      for (const who of [other.ownerId, "nobody"]) {
        expect(await practiceReport(who, practiceId, client)).toBeNull();
        expect(await playNext(who, practiceId, { client })).toEqual({
          played: false,
          why: "not_found",
        });
        expect(await playToEnd(who, practiceId, { client })).toEqual({ steps: 0 });
        expect(await answerOffer(who, practiceId, true, { client })).toBe("not_found");
      }
      // Nothing ran for them.
      expect(await queuedFor(practiceId)).toBe(jobsBefore);
    });
  });

  describe("starting one", () => {
    const start = async (over: Record<string, unknown> = {}) => {
      const owner = await seedOwner(client);
      people.push(owner.ownerId);
      const result = await startPractice(
        owner.ownerId,
        { billId: owner.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000, ...over },
        { client, now: NOW },
      );
      return { owner, result };
    };

    it("refuses limits that are not believable, and makes nothing", async () => {
      for (const over of [
        { acceptCents: 9799 },
        { targetCents: 9500 },
        { targetCents: 1 },
        { acceptCents: -5 },
        { targetCents: 75.5 },
        { desk: "nobody" },
        { billId: "nope" },
      ]) {
        const { owner, result } = await start(over);
        expect(result.ok, JSON.stringify(over)).toBe(false);
        expect(await livePractice(owner.ownerId, client)).toBe(0);
      }
    });

    it("refuses a bill that isn't someone's own, or isn't read", async () => {
      const a = await seedOwner(client);
      const b = await seedOwner(client);
      people.push(a.ownerId, b.ownerId);
      const theirs = await startPractice(
        a.ownerId,
        { billId: b.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
        { client, now: NOW },
      );
      expect(theirs.ok).toBe(false);
      await client.businessBill.update({ where: { id: a.billId }, data: { status: "reading" } });
      const unread = await startPractice(
        a.ownerId,
        { billId: a.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
        { client, now: NOW },
      );
      expect(unread.ok).toBe(false);
      expect(await livePractice(a.ownerId, client)).toBe(0);
      expect(await livePractice(b.ownerId, client)).toBe(0);
    });

    it("caps how many are alive at once per owner", async () => {
      const owner = await seedOwner(client);
      people.push(owner.ownerId);
      for (let i = 0; i < PRACTICE_MAX_LIVE_PER_OWNER; i++) {
        const r = await startPractice(
          owner.ownerId,
          { billId: owner.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
          { client, now: NOW },
        );
        expect(r.ok).toBe(true);
      }
      const over = await startPractice(
        owner.ownerId,
        { billId: owner.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
        { client, now: NOW },
      );
      expect(over.ok).toBe(false);
      expect(await livePractice(owner.ownerId, client)).toBe(PRACTICE_MAX_LIVE_PER_OWNER);
    });

    it("does nothing with BUSINESS off", async () => {
      vi.stubEnv("BUSINESS", "");
      try {
        const { owner, result } = await start();
        expect(result.ok).toBe(false);
        expect(await livePractice(owner.ownerId, client)).toBe(0);
      } finally {
        vi.stubEnv("BUSINESS", "1");
      }
    });

    it("counts for no landing trial: no trial counter is touched, and the person is a trial id", async () => {
      const { owner, result } = await start();
      expect(result.ok).toBe(true);
      expect(doors.countTry).not.toHaveBeenCalled();
      // The trial sweep's and the metrics' own filter leaves a practice person out.
      const id = result.ok ? result.practiceId : "";
      expect(id.startsWith("trial_practice_")).toBe(true);
      expect(
        await client.user.count({ where: { id, NOT: { id: { startsWith: "trial_" } } } }),
      ).toBe(0);
      expect(await livePractice(owner.ownerId, client)).toBe(1);
    });
  });

  describe("the practice clock", () => {
    it("runs only this case's jobs, each once", async () => {
      const a = await run("summit");
      const b = await run("summit");
      const bJobs = await client.job.count({
        where: { status: "queued", payload: { path: ["userId"], equals: b.practiceId } },
      });
      const first = await playNext(a.owner.ownerId, a.practiceId, { client });
      expect(first).toMatchObject({ played: true, kind: "agent_step" });
      // The other case's jobs were not touched.
      expect(
        await client.job.count({
          where: { status: "queued", payload: { path: ["userId"], equals: b.practiceId } },
        }),
      ).toBe(bJobs);
      // Playing runs the next job, not the same one again.
      const queued = await nextJobOf(a.practiceId, client);
      const second = await playNext(a.owner.ownerId, a.practiceId, { client });
      expect(second).toMatchObject({ played: true, kind: queued?.kind });
      const done = await client.job.findMany({
        where: { status: "done", payload: { path: ["userId"], equals: a.practiceId } },
        select: { id: true, attempts: true },
      });
      for (const job of done) expect(job.attempts).toBe(1);
    });

    it("plays nothing once nothing is queued, and twice does nothing twice", async () => {
      const { owner, practiceId } = await run("northgate");
      await playToEnd(owner.ownerId, practiceId, { client });
      const events = (await eventsOf(practiceId)).length;
      for (let i = 0; i < 5; i++) await playNext(owner.ownerId, practiceId, { client });
      expect((await eventsOf(practiceId)).length).toBe(events);
    });
  });

  describe("review round: what the case is held to", () => {
    // A desk that says what a test wants it to say, put back after.
    const saying = (id: DeskId, reply: (said: string[]) => string) => {
      const before = DESKS[id].reply;
      DESKS[id].reply = ({ said }) => `${reply(said)} Ticket ${said.length}.`;
      return () => {
        DESKS[id].reply = before;
      };
    };

    it("the owner's yes is on the case's clock: the next bill is waited for from that day", async () => {
      const { owner, practiceId, actionId } = await run("summit", 7000, 8000);
      await playToEnd(owner.ownerId, practiceId, { client });
      const last = (await eventsOf(practiceId)).at(-1)!;
      await answerOffer(owner.ownerId, practiceId, true, { client });
      const events = await eventsOf(practiceId);
      const yes = events.find((e) => e.type === "offer_decided")!;
      expect(yes.createdAt.getTime()).toBeGreaterThanOrEqual(last.createdAt.getTime());
      const deal = events.find((e) => e.type === "acceptance_sent")!;
      const billOn = (deal.payload as { billOn: string }).billOn;
      const day = deal.createdAt.toISOString().slice(0, 10);
      expect(Date.parse(`${billOn}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)).toBe(
        30 * 86_400_000,
      );
      await playToEnd(owner.ownerId, practiceId, { client });
      await expectSound(practiceId, actionId);
    });

    it("a price that holds a few months is the owner's: the acceptance, the diary and the page say the months", async () => {
      const put = saying("harbor", (said) =>
        said.some((s) => s.includes("account number ends in"))
          ? "We can take $25.00 off your monthly price for 3 months. This comes with no new contract."
          : "Before we go further, please send the account number and the service address.",
      );
      try {
        const { owner, practiceId, actionId } = await run("harbor", 7000, 9000);
        await playToEnd(owner.ownerId, practiceId, { client });
        const waiting = await practiceReport(owner.ownerId, practiceId, client);
        expect(waiting?.waiting).toMatchObject({ months: 3 });
        const read = (await eventsOf(practiceId)).filter((e) => e.type === "offer_read").at(-1)!;
        expect(read.payload).toMatchObject({ next: "ask_owner", tier: "A", months: 3 });
        const record = await client.caseDecision.findFirstOrThrow({
          where: { userId: practiceId, point: "offer" },
        });
        expect(record.why).toEqual(["lower_price", "price_ends_soon"]);
        await answerOffer(owner.ownerId, practiceId, true, { client });
        await playToEnd(owner.ownerId, practiceId, { client });
        const done = await practiceReport(owner.ownerId, practiceId, client);
        expect(done?.verdict).toBe("proven");
        expect(done?.agreedMonths).toBe(3);
        const said = done!.timeline.map((t) => t.message?.body ?? "").join("\n");
        expect(said).toContain("a month for 3 months");
        expect(done!.timeline.map((t) => t.words).join("\n")).toContain("for 3 months");
        await expectSound(practiceId, actionId);
      } finally {
        put();
      }
    });

    it("a vendor that repeats itself isn't pushed again: the owner has it after the second reply", async () => {
      const { owner, practiceId } = await run("harbor", 7000, 8000);
      await playToEnd(owner.ownerId, practiceId, { client });
      const reads = (await eventsOf(practiceId)).filter((e) => e.type === "offer_read");
      expect(reads.map((e) => (e.payload as { next: string }).next)).toEqual([
        "push_back",
        "ask_owner",
      ]);
      const record = await client.caseDecision.findFirstOrThrow({
        where: { userId: practiceId, point: "offer", chosen: "ask_owner" },
      });
      expect(record.why).toContain("vendor_not_moving");
    });

    it("a desk that keeps asking is answered three times, then the owner has the case, and the record agrees", async () => {
      const put = saying(
        "harbor",
        () => "Before we go further, please send the account number and the service address.",
      );
      try {
        const { owner, practiceId, actionId } = await run("harbor");
        await playToEnd(owner.ownerId, practiceId, { client });
        const events = await eventsOf(practiceId);
        const reads = events
          .filter((e) => e.type === "reply_read")
          .map((e) => (e.payload as { next: string }).next);
        expect(reads).toEqual(["answer", "answer", "answer", "ask"]);
        const last = await client.caseDecision.findFirstOrThrow({
          where: { userId: practiceId, point: "reading", chosen: "ask" },
        });
        expect(last.options).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code: "answer", open: false, blockedBy: "answers_spent" }),
          ]),
        );
        const report = await practiceReport(owner.ownerId, practiceId, client);
        expect(report?.over).toBe(true);
        expect(report?.state).toEqual({ status: "waiting_on_user", agent: "waiting_reply" });
        await expectSound(practiceId, actionId);
      } finally {
        put();
      }
    });

    it("a message that fails the message check stops the case, and it reads as stopped, not working", async () => {
      world.guardFails = true;
      try {
        const { owner, practiceId } = await run("harbor");
        await playToEnd(owner.ownerId, practiceId, { client });
        const report = await practiceReport(owner.ownerId, practiceId, client);
        expect(report?.over).toBe(true);
        expect(report?.timeline.map((t) => t.words).join("\n")).toContain("Jane stopped");
        expect(report?.timeline.map((t) => t.words).join("\n")).not.toMatch(/team/i);
      } finally {
        world.guardFails = false;
      }
    });

    it("a copy of the owner's bill goes when the owner deletes that bill, and all of them when they delete their account", async () => {
      const owner = await seedOwner(client);
      const other = await seedOwner(client);
      people.push(owner.ownerId, other.ownerId);
      const second = await client.businessBill.create({
        data: {
          userId: owner.ownerId,
          businessId: owner.businessId,
          status: "read",
          fileName: "two.pdf",
          contentType: "application/pdf",
          sizeBytes: 1,
          fileSha256: crypto.randomUUID().replaceAll("-", ""),
          billDate: new Date("2026-12-10T00:00:00Z"),
        },
      });
      await client.businessBillLine.create({
        data: {
          userId: owner.ownerId,
          billId: second.id,
          position: 1,
          page: 1,
          sectionHeading: "m",
          description: "Internet",
          quote: "Internet",
          amountCents: 5000,
          chargeClass: "recurring",
          classSource: "heading",
        },
      });
      const make = async (who: typeof owner, billId: string) => {
        const r = await startPractice(
          who.ownerId,
          { billId, desk: "harbor", targetCents: 3500, acceptCents: 4500 },
          { client },
        );
        if (!r.ok) throw new Error(r.why);
        return r.practiceId;
      };
      const onFirst = await make(owner, owner.billId);
      const onSecond = await make(owner, second.id);
      const others = await make(other, other.billId);
      expect(await deleteBill(owner.ownerId, owner.billId, { client })).toBe(true);
      expect(await client.user.count({ where: { id: onFirst } })).toBe(0);
      expect(
        await client.job.count({ where: { payload: { path: ["userId"], equals: onFirst } } }),
      ).toBe(0);
      // The copy made from the other bill, and another owner's, stay.
      expect(await client.user.count({ where: { id: { in: [onSecond, others] } } })).toBe(2);
      await deleteAllData(owner.ownerId, { client });
      expect(await client.user.count({ where: { id: onSecond } })).toBe(0);
      expect(await client.user.count({ where: { id: others } })).toBe(1);
    });

    it("a person with the right prefix but no case of this owner's is refused", async () => {
      const owner = await seedOwner(client);
      const stranger = await seedOwner(client);
      people.push(owner.ownerId, stranger.ownerId);
      const forged = `${ownerStamp(owner.ownerId)}${"b".repeat(24)}`;
      people.push(forged);
      await client.user.create({ data: { id: forged, email: `${forged}@try.jane.invalid` } });
      // No case at all.
      expect(await ownedPractice(owner.ownerId, forged, client)).toBeNull();
      // A case made for someone else, under this owner's prefix.
      await client.finding.create({
        data: {
          userId: forged,
          type: "bill_negotiation",
          key: "forged",
          title: "x",
          confidence: "high",
          evidence: { practice: 1, ownerId: stranger.ownerId },
        },
      });
      expect(await ownedPractice(owner.ownerId, forged, client)).toBeNull();
      expect(await ownedPractice(stranger.ownerId, forged, client)).toBeNull();
    });

    it("six starts at once leave exactly five, and a start that fails leaves no one behind", async () => {
      const owner = await seedOwner(client);
      people.push(owner.ownerId);
      const start = () =>
        startPractice(
          owner.ownerId,
          { billId: owner.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
          { client },
        );
      const results = await Promise.all(Array.from({ length: 6 }, start));
      expect(results.filter((r) => r.ok)).toHaveLength(PRACTICE_MAX_LIVE_PER_OWNER);
      expect(await livePractice(owner.ownerId, client)).toBe(PRACTICE_MAX_LIVE_PER_OWNER);

      const fresh = await seedOwner(client);
      people.push(fresh.ownerId);
      world.startFails = true;
      try {
        await expect(
          startPractice(
            fresh.ownerId,
            { billId: fresh.billId, desk: "harbor", targetCents: 7500, acceptCents: 9000 },
            { client },
          ),
        ).rejects.toThrow("the queue is down");
      } finally {
        world.startFails = false;
      }
      expect(await livePractice(fresh.ownerId, client)).toBe(0);
    });

    it("the doors where mail and calls leave refuse a practice case before any provider code", async () => {
      const { practiceId } = await run("harbor");
      await expect(
        sendAgentMail({
          to: "real@company.example",
          subject: "s",
          text: "t",
          replyTo: "r@x.example",
          userId: practiceId,
        }),
      ).rejects.toThrow("never sends real email");
      // A practice vendor's address is refused whoever asks.
      await expect(
        sendAgentMail({
          to: "support@harbor-cable.simulated-support.example",
          subject: "s",
          text: "t",
          replyTo: "r@x.example",
        }),
      ).rejects.toThrow("never sends real email");
      await expect(startCall(practiceId, {} as never)).rejects.toThrow("never starts a call");
      expect(doors.email).not.toHaveBeenCalled();
      expect(doors.fetch).not.toHaveBeenCalled();
    });

    it("the ordinary job runners leave a practice case's jobs to the practice clock", async () => {
      const { owner, practiceId } = await run("harbor");
      const queued = await client.job.findFirstOrThrow({
        where: { status: "queued", payload: { path: ["userId"], equals: practiceId } },
      });
      const handler = vi.fn(async () => {});
      const far = new Date("2099-01-01T00:00:00Z");
      // By time, however late: not run.
      const ran = await runDueJobs({
        client,
        now: far,
        userIds: [practiceId],
        kinds: ["agent_step"],
        handlers: { agent_step: handler },
      });
      expect(ran).toEqual({ done: 0, retried: 0, failed: 0 });
      expect(handler).not.toHaveBeenCalled();
      expect((await client.job.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe(
        "queued",
      );
      // By its id, which is how the practice clock names it: run.
      expect(await runJob(queued.id, { client, now: far, handlers: { agent_step: handler } })).toBe(
        "done",
      );
      expect(handler).toHaveBeenCalledTimes(1);
      void owner;
    });
  });

  it("a practice mark on anyone but a practice person is not worked", async () => {
    // A sample person who is not a practice person, with a finding that says it is one.
    const id = `trial_${"b".repeat(24)}`;
    people.push(id);
    await client.user.create({ data: { id, email: `${id}@try.jane.invalid` } });
    const finding = await client.finding.create({
      data: {
        userId: id,
        type: "bill_negotiation",
        key: "forged",
        title: "Forged",
        confidence: "high",
        status: "approved",
        evidence: { practice: 1, merchant: "Forged Vendor" },
      },
    });
    const decision = await client.decision.create({
      data: { userId: id, findingId: finding.id, choice: "yes", cardSnapshot: {} },
    });
    const action = await client.action.create({
      data: { userId: id, decisionId: decision.id, type: "negotiate_bill" },
    });
    const { startAgent, agentStep } = await import("@/lib/agent/run");
    await startAgent(id, action.id, { client });
    await agentStep(id, action.id, { client });
    const row = await client.action.findUniqueOrThrow({ where: { id: action.id } });
    expect(row.agentState).toBe("handed_off");
    expect(
      await client.agentMessage.count({ where: { actionId: action.id, direction: "outbound" } }),
    ).toBe(0);
  });

  it("never reaches a provider even where real email is set up: the door is checked at the send", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test_not_real");
    vi.stubEnv("EMAIL_FROM", "Jane <agent@example.com>");
    vi.stubEnv("AGENT_INBOUND_DOMAIN", "agent.example.com");
    try {
      const { owner, practiceId, actionId } = await run("harbor");
      await playToEnd(owner.ownerId, practiceId, { client });
      expect((await practiceReport(owner.ownerId, practiceId, client))?.verdict).toBe("proven");
      await expectSound(practiceId, actionId);
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv("BUSINESS", "1");
    }
  });

  it("writes every record in words: nothing shows as a raw code", async () => {
    for (const id of DESK_IDS) {
      const { owner, practiceId } = await run(id, 7000, 8000);
      await playToEnd(owner.ownerId, practiceId, { client });
    }
    const stamps = people.map((id) => ownerStamp(id));
    const rows = await client.caseDecision.findMany({
      where: { OR: stamps.map((s) => ({ userId: { startsWith: s } })) },
    });
    expect(rows.length).toBeGreaterThan(10);
    const points = new Set(rows.map((r) => r.point));
    expect(points).toContain("offer");
    for (const row of rows) {
      const shown = shownDecision(row as never);
      const all = [
        shown.question,
        shown.chosen,
        ...shown.why,
        ...shown.options.flatMap((o) => [o.words, o.ruledOutBy ?? ""]),
        ...shown.facts.flatMap((f) => [f.label, f.value]),
      ];
      for (const words of all) expect(words, `${row.point}: ${words}`).not.toMatch(/[a-z]+_[a-z]+/);
    }
  });

  it("opens on the team's page, in words that fit a bill case", async () => {
    const { owner, practiceId, actionId } = await run("summit");
    await playToEnd(owner.ownerId, practiceId, { client });
    const shown = await getActionForAdmin(ADMIN, actionId, { client });
    expect(shown?.id).toBe(actionId);
    const { entries } = await caseTimeline(ADMIN, actionId, { client });
    const words = entries.map((e) => e.words).join("\n");
    expect(words).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    expect(words).toContain("the vendor offered");
    const accepted = entries.find((e) => e.words.startsWith("Sent the acceptance"));
    expect(accepted?.rule?.after).toBe("In progress, Jane is waiting for next month's bill");
    // The offer decision lists all five ways, each ruled out by a rule in words.
    const offer = entries.find((e) => e.decision?.question.startsWith("What should Jane do"));
    expect(offer?.decision?.options).toHaveLength(5);
    for (const option of offer!.decision!.options) {
      if (!option.chosen) expect(option.ruledOutBy).toMatch(/\w/);
    }
    const last = entries.at(-1);
    expect(last?.rule?.after).toBe("Done, Jane is finished");
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GateOneConfig } from "@/config/gate-one";
import { type Prisma, PrismaClient } from "@/generated/prisma/client";
import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";
import {
  computeGateOne,
  gateOneLeftOut,
  loadGateOneRows,
  type GateOneCounts,
  type GateOneInput,
} from "./gate-one";
import { computeGateOneSql, loadGateOne } from "./gate-one-sql";
import { systemDb } from "./system-db";

// Gate 1 (spec step 299) at the edges of its rules, against a real, migrated database: rows on
// each window's first and last moment and just outside it, the people #2 and #3 count, a yes
// before the first link, a second link and a later upload, #6's last day and last moment, and
// moves as step 309 records them. The SQL must give what the definitions say, and agree with the
// readable definition on them. Everything is made in 2007, inside one transaction that is always
// rolled back: no other test sees these rows, and nothing is left behind.
const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
const at = (day: string, time = "12:00:00") => new Date(`${day}T${time}Z`);
const plus = (date: Date, days: number, ms = 0) => new Date(date.getTime() + days * DAY + ms);

const CONFIG: GateOneConfig = { ...AS_WRITTEN, startDay: "2007-01-08", gateDay: "2007-04-02" };
const START = at("2007-01-08", "00:00:00");
const TODAY = at("2007-03-15");
const GATE = at("2007-04-02", "00:00:00");
const LAST = plus(GATE, 0, -1);
const GATE_DAY_END = plus(GATE, 1, -1);
const AFTER = at("2007-04-10");
// Plaid's tenth trial link: aiBySystem's, below.
const TENTH = at("2007-01-22");

const asOfToday = (leftOut: string[], config = CONFIG): GateOneInput => ({
  start: START,
  asOf: TODAY,
  lastAskedDay: "2007-03-15",
  lastEnteredAt: TODAY,
  leftOut,
  config,
});
const verdict = (leftOut: string[]): GateOneInput => ({
  start: START,
  asOf: LAST,
  lastAskedDay: "2007-04-02",
  lastEnteredAt: GATE_DAY_END,
  leftOut,
  config: CONFIG,
});
// The day before today, when the latest entry is one saved later about an earlier day.
const dayBefore = (leftOut: string[]): GateOneInput => ({
  ...asOfToday(leftOut),
  asOf: plus(TODAY, -1),
  lastAskedDay: "2007-03-14",
  lastEnteredAt: plus(TODAY, -1),
});

const TODAY_COUNTS: GateOneCounts = {
  // Everyone below with a real bank link from the start day's first moment on (pre linked a moment
  // before it), and upAtTenth by an upload on the tenth link's moment (upBefore's came a moment
  // before it). plaidUp linked and uploaded: the three uploaders show apart.
  linked: { people: 30, plaid: 29, uploadOnly: 1, uploaders: 3, tenthPlaidLinkAt: TENTH },
  // All 30 are 14 days past their link (cohort14 exactly). Yes: twice, edge14 and undoLater (whose
  // undo comes after today); practicePlan's practice move counts; aiOwn's AI proposal doesn't.
  approved: { cohort: 30, approved: 4, yes: 3, didItThemselves: 1, practice: 1, aiProposals: 1 },
  // All but cohort14 are 30 days past their link (cohort30 exactly). Opened the app: twice, pv23,
  // pv30, both and cohort30; only clicked through a digest: clickIn23 and clickIn30.
  active: { cohort: 29, active: 7, clickOnly: 2 },
  // joinAuditLate's join audit row comes after today, so where they joined isn't known yet.
  waitlist: { linked: 30, joined: 2, from: { card: 1, plan: 0, report: 0, unknown: 1 } },
  members: { linked: 30, paid: 1 },
  // Asked today and saved this morning.
  ownAi: { asked: 12, saidYes: 6, askedOn: "2007-03-15" },
};
const VERDICT_COUNTS: GateOneCounts = {
  ...TODAY_COUNTS,
  // undoLater took the yes back; edge14 and twice keep theirs.
  approved: { cohort: 30, approved: 3, yes: 2, didItThemselves: 1, practice: 1, aiProposals: 1 },
  active: { cohort: 30, active: 7, clickOnly: 2 },
  waitlist: { linked: 30, joined: 2, from: { card: 1, plan: 0, report: 1, unknown: 0 } },
  members: { linked: 30, paid: 2 },
  // Asked on the gate day and saved on it; the entry saved after the gate day doesn't count.
  ownAi: { asked: 16, saidYes: 5, askedOn: "2007-04-02" },
};

class RolledBack extends Error {}

describe.runIf(url)("Gate 1 at the edges of its rules, against a real database", () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID().slice(0, 8);

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });
  afterAll(async () => {
    await client.$disconnect();
  });

  async function seed(tx: PrismaClient) {
    const person = async (name: string) =>
      (
        await tx.user.create({
          data: { email: `gate1e-${name.toLowerCase()}-${suffix}@example.com` },
        })
      ).id;
    const event = (
      userId: string,
      name: string,
      when: Date,
      properties: Prisma.InputJsonObject = {},
    ) => tx.analyticsEvent.create({ data: { userId, name, properties, createdAt: when } });
    const audit = (
      event: string,
      when: Date,
      metadata: Prisma.InputJsonObject,
      who: { actorId?: string | null; target?: [string, string] } = {},
    ) =>
      tx.auditLog.create({
        data: {
          actorId: who.actorId ?? null,
          actorType: who.actorId ? "user" : "system",
          event,
          targetType: who.target?.[0] ?? null,
          targetId: who.target?.[1] ?? null,
          metadata,
          createdAt: when,
        },
      });
    // A bank link as the app records it: item_linked in the audit log, link_succeeded in analytics.
    const link = async (userId: string, when: Date, demo = false) => {
      await audit("item_linked", when, demo ? { demo: true } : {}, {
        actorId: userId,
        target: ["plaid_item", `item-${suffix}-${when.getTime()}`],
      });
      await event(userId, "link_succeeded", when, demo ? { demo: true } : {});
    };
    const linked = async (name: string, when: Date) => {
      const userId = await person(name);
      await link(userId, when);
      return userId;
    };
    const answer = (userId: string, when: Date, choice: string, decisionId: string) =>
      audit(
        "decision_made",
        when,
        { choice, source: "card", decision_id: decisionId, changed_options: false },
        { actorId: userId, target: ["finding", `finding-${suffix}`] },
      );
    // A move as step 309's pipeline records it: its plan, naming the grant of an AI that proposed
    // it, then a yes that doesn't say who proposed it.
    const planned = (
      userId: string,
      when: Date,
      action: string,
      more: Prisma.InputJsonObject = {},
    ) =>
      audit(
        "connector_action_planned",
        when,
        { connector: "gate1e", action, kind: "transfer", cents: 2500, dry_run: true, ...more },
        { actorId: userId, target: ["user", userId] },
      );
    const approved = (userId: string, actorId: string | null, when: Date, action: string) =>
      audit(
        "connector_action_approved",
        when,
        { connector: "gate1e", action, cents: 2500, run_at: when.toISOString() },
        { actorId, target: ["user", userId] },
      );
    const visit = (userId: string, when: Date, kind = "page_view") =>
      tx.activityEvent.create({
        data: { userId, visitId: `gate1e-${suffix}`, kind, path: "/report", createdAt: when },
      });
    const opened = (userId: string, when: Date) =>
      tx.digest.create({
        data: { userId, weekStart: at("2007-02-05", "00:00:00"), payload: {}, openedAt: when },
      });
    const statement = (userId: string, when: Date) =>
      event(userId, "upload_succeeded", when, { format: "chase_csv", rows: 40 });

    // Real bank links, in order: the tenth is aiBySystem's (the demo bank's isn't one of them).
    await linked("pre", plus(START, 0, -1));
    await linked("atStart", START);
    const twice = await linked("twice", at("2007-01-10"));
    const plaidUp = await linked("plaidUp", at("2007-01-11"));
    const edge14 = await linked("edge14", at("2007-01-12"));
    const late14 = await linked("late14", at("2007-01-13"));
    // Tried the demo bank and said yes on its sample data, then linked a real bank.
    const demoFirst = await person("demoFirst");
    await link(demoFirst, at("2007-01-14"), true);
    await answer(demoFirst, at("2007-01-15"), "yes", `d-demo-${suffix}`);
    await link(demoFirst, at("2007-01-19"));
    const aiOwn = await linked("aiOwn", at("2007-01-20"));
    const aiByOther = await linked("aiByOther", at("2007-01-21"));
    const aiBySystem = await linked("aiBySystem", TENTH);

    // Statement uploads on the tenth link's moment, and a moment before it.
    await statement(await person("upAtTenth"), TENTH);
    await statement(await person("upBefore"), plus(TENTH, 0, -1));

    // #2's edges. twice is dated by the first of two links: the yes is within 14 days of it.
    await answer(twice, at("2007-01-12"), "yes", `d-twice-${suffix}`);
    await visit(twice, at("2007-02-04"));
    await link(twice, at("2007-02-05"));
    await statement(plaidUp, at("2007-02-10"));
    await answer(edge14, plus(at("2007-01-12"), 14), "yes", `d-edge-${suffix}`);
    await answer(late14, plus(at("2007-01-13"), 14, 1), "yes", `d-late-${suffix}`);
    // AI proposals: approved by the person, by someone else, and by the system.
    await planned(aiOwn, at("2007-01-21"), `a-own-${suffix}`, { grant_id: `g-${suffix}` });
    await approved(aiOwn, aiOwn, at("2007-01-21", "13:00:00"), `a-own-${suffix}`);
    await planned(aiByOther, at("2007-01-22"), `a-other-${suffix}`, { grant_id: `g-${suffix}` });
    await approved(aiByOther, aiOwn, at("2007-01-22", "13:00:00"), `a-other-${suffix}`);
    await planned(aiBySystem, at("2007-01-23"), `a-system-${suffix}`, { grant_id: `g-${suffix}` });
    await approved(aiBySystem, null, at("2007-01-23", "13:00:00"), `a-system-${suffix}`);
    // A move the person planned, a practice move marked on its plan, and an AI's proposal
    // approved 15 days after the link.
    const plain = await linked("plainApproval", at("2007-01-23"));
    await planned(plain, at("2007-01-24"), `a-plain-${suffix}`, { grant_id: null });
    await approved(plain, plain, at("2007-01-24", "13:00:00"), `a-plain-${suffix}`);
    const practice = await linked("practicePlan", at("2007-01-24"));
    await planned(practice, at("2007-01-25"), `a-practice-${suffix}`, { practice: true });
    await approved(practice, practice, at("2007-01-25", "13:00:00"), `a-practice-${suffix}`);
    const aiLate = await linked("aiLate", at("2007-01-25"));
    await planned(aiLate, at("2007-02-09"), `a-late-${suffix}`, { grant_id: `g-${suffix}` });
    await approved(aiLate, aiLate, at("2007-02-09", "13:00:00"), `a-late-${suffix}`);
    // A yes taken back after today, and the person's own saving states.
    const undoLater = await linked("undoLater", at("2007-01-26"));
    await answer(undoLater, at("2007-01-27"), "yes", `d-undo-${suffix}`);
    await audit(
      "decision_undone",
      plus(TODAY, 1),
      { decision_id: `d-undo-${suffix}`, source: "card" },
      { actorId: undoLater, target: ["finding", `finding-${suffix}`] },
    );
    for (const [name, day, to] of [
      ["heldOnly", "2007-01-27", "held"],
      ["doneOnly", "2007-01-28", "done"],
    ] as const) {
      const userId = await linked(name, at(day));
      await audit(
        "saving_state_changed",
        plus(at(day), 1),
        { key: "k", from: null, to, cents: 900 },
        { actorId: userId, target: ["suggestion_outcome", `outcome-${suffix}-${name}`] },
      );
    }

    // #3's edges: days 23 to 30 after each link, to the moment.
    const pv23 = await linked("pv23", at("2007-01-30"));
    await visit(pv23, plus(at("2007-01-30"), 23));
    const pv30 = await linked("pv30", at("2007-01-31"));
    await visit(pv30, plus(at("2007-01-31"), 30));
    const pvOut = await linked("pvOut", at("2007-02-01"));
    await visit(pvOut, plus(at("2007-02-01"), 23, -1));
    await visit(pvOut, plus(at("2007-02-01"), 30, 1));
    const clickIn23 = await linked("clickIn23", at("2007-02-02"));
    await opened(clickIn23, plus(at("2007-02-02"), 23));
    const clickIn30 = await linked("clickIn30", at("2007-02-03"));
    await event(clickIn30, "digest_clicked", plus(at("2007-02-03"), 30));
    const clickOut = await linked("clickOut", at("2007-02-04"));
    await event(clickOut, "digest_clicked", plus(at("2007-02-04"), 23, -1));
    await opened(clickOut, plus(at("2007-02-04"), 30, 1));
    const both = await linked("both", at("2007-02-06"));
    await visit(both, plus(at("2007-02-06"), 24));
    await event(both, "digest_clicked", plus(at("2007-02-06"), 24));
    // Clicks and errors the activity log keeps aren't page views.
    const otherKinds = await linked("otherKinds", at("2007-02-07"));
    await visit(otherKinds, plus(at("2007-02-07"), 25), "click");
    await visit(otherKinds, plus(at("2007-02-07"), 25), "error");

    // #4: two join audit rows (the first one's place counts), and one written after today.
    const join2 = await linked("join2", at("2007-02-08"));
    await tx.janeCashWaitlistEntry.create({ data: { userId: join2, joinedAt: at("2007-02-10") } });
    await audit(
      "jane_cash_waitlist_joined",
      at("2007-02-10"),
      { from: "card" },
      { actorId: join2 },
    );
    await audit(
      "jane_cash_waitlist_joined",
      at("2007-02-11"),
      { from: "plan" },
      { actorId: join2 },
    );
    const joinLate = await linked("joinAuditLate", at("2007-02-09"));
    await tx.janeCashWaitlistEntry.create({
      data: { userId: joinLate, joinedAt: plus(TODAY, 0, -3_600_000) },
    });
    await audit(
      "jane_cash_waitlist_joined",
      plus(TODAY, 0, 3_600_000),
      { from: "report" },
      { actorId: joinLate },
    );

    // #5: a payment the day before today, and one the day after.
    for (const [name, day, when] of [
      ["paidLate", "2007-02-10", plus(TODAY, 1)],
      ["paidIn", "2007-02-11", plus(TODAY, -1)],
    ] as const) {
      const userId = await linked(name, at(day));
      await tx.membershipIntent.create({
        data: {
          userId,
          kind: "paid",
          amountCents: 4900,
          stripeSessionId: `cs_gate1e_${name}_${suffix}`,
          createdAt: when,
        },
      });
    }

    // Exactly 30 and exactly 14 days past their link today.
    const cohort30 = await linked("cohort30", plus(TODAY, -30));
    await visit(cohort30, plus(TODAY, -7));
    await linked("cohort14", plus(TODAY, -14));

    // #6: a later entry about an earlier day, one asked today, one asked on the gate day, one
    // saved after the gate day about a day before it, and one asked after the gate day.
    for (const [asked, saidYes, askedOn, enteredAt] of [
      [10, 3, "2007-03-10", at("2007-03-10", "10:00:00")],
      [8, 2, "2007-03-01", at("2007-03-12", "10:00:00")],
      [12, 6, "2007-03-15", at("2007-03-15", "09:00:00")],
      [16, 5, "2007-04-02", at("2007-04-02", "15:00:00")],
      [40, 1, "2007-03-30", at("2007-04-05", "10:00:00")],
      [50, 50, "2007-04-03", at("2007-04-03", "10:00:00")],
    ] as const) {
      await tx.gateOneAiAnswer.create({
        data: { asked, saidYes, askedOn: at(askedOn, "00:00:00"), enteredAt },
      });
    }
  }

  it("gives what the definitions say on every edge, agrees with them, and keeps nothing", async () => {
    try {
      await client.$transaction(
        async (transaction) => {
          const tx = transaction as unknown as PrismaClient;
          // The tenth link and #6 are read across the whole database: a stray row would move them,
          // so say so plainly rather than fail on a number.
          const stray = {
            links: await tx.auditLog.count({
              where: { event: "item_linked", createdAt: { lte: LAST } },
            }),
            events: await tx.analyticsEvent.count({
              where: {
                name: { in: ["link_succeeded", "upload_succeeded"] },
                createdAt: { gte: at("2007-01-01", "00:00:00"), lte: LAST },
              },
            }),
            entries: await tx.gateOneAiAnswer.count({
              where: { askedOn: { lte: at("2007-04-03", "00:00:00") }, enteredAt: { lte: AFTER } },
            }),
          };
          expect(stray).toEqual({ links: 0, events: 0, entries: 0 });

          await seed(tx);
          const leftOut = await gateOneLeftOut({ client: tx });
          const sql = (input: GateOneInput) =>
            computeGateOneSql(systemDb("test: gate one's edges", tx), input);
          expect(await sql(asOfToday(leftOut))).toEqual(TODAY_COUNTS);
          expect(await sql(verdict(leftOut))).toEqual(VERDICT_COUNTS);
          expect((await sql(dayBefore(leftOut))).ownAi).toEqual({
            asked: 8,
            saidYes: 2,
            askedOn: "2007-03-01",
          });

          // The page's own reading: the verdict from the gate day on, with the gate day's #6
          // entry once it's saved, and never one saved after the gate day.
          const after = await loadGateOne({ client: tx, now: AFTER, config: CONFIG });
          expect(after).toMatchObject({ final: true, asOf: LAST, counts: VERDICT_COUNTS });
          const onGateDay = await loadGateOne({ client: tx, now: GATE, config: CONFIG });
          expect(onGateDay).toMatchObject({
            final: true,
            asOf: LAST,
            counts: { ownAi: TODAY_COUNTS.ownAi },
          });

          // The readable definition over the same rows, with the same people left out.
          const rows = await loadGateOneRows({ client: tx });
          const inputs: [string, GateOneInput][] = [
            ["as of today", asOfToday(leftOut)],
            ["the verdict", verdict(leftOut)],
            ["the day before", dayBefore(leftOut)],
            [
              "AI proposals counted, practice not",
              asOfToday(leftOut, {
                ...CONFIG,
                aiProposalApprovalsCount: true,
                practiceSweepYesesCount: false,
              }),
            ],
          ];
          for (const [name, input] of inputs) {
            expect(await sql(input), name).toEqual(computeGateOne(rows, input));
          }
          throw new RolledBack("nothing is kept");
        },
        { isolationLevel: "RepeatableRead", timeout: 120_000 },
      );
    } catch (error) {
      if (!(error instanceof RolledBack)) throw error;
    }
    expect(
      await client.user.count({ where: { email: { endsWith: `-${suffix}@example.com` } } }),
    ).toBe(0);
  });
});

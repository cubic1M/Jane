import { createHmac } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { GateOneConfig } from "@/config/gate-one";
import { type Prisma, PrismaClient } from "@/generated/prisma/client";
import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";

// Gate 1 (spec step 299) against a real, migrated database. The paid membership comes in through
// Stripe's webhook, whose audit row and event go through the app's default client, so that client
// is pointed at the scratch database too (as src/lib/jane-cash/waitlist.integration.test.ts does).
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
});

import { POST as stripeWebhook } from "@/app/api/stripe/webhook/route";
import {
  computeGateOne,
  gateOneLeftOut,
  loadGateOneRows,
  type GateOneCounts,
  type GateOneInput,
} from "./gate-one";
import { computeGateOneSql, loadGateOne } from "./gate-one-sql";
import { systemDb } from "./system-db";

// People seeded in 2009, with the start day and the gate day in it, so other tests' rows (today's,
// or the metrics tests' 2001) fall outside every window. Each person's story is beside them below;
// the expected numbers follow from the definitions in src/lib/gate-one.ts.
const url = process.env.TEST_DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
const at = (day: string, time = "12:00:00") => new Date(`${day}T${time}Z`);
const plus = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

const CONFIG: GateOneConfig = { ...AS_WRITTEN, startDay: "2009-01-05", gateDay: "2009-03-31" };
const START = at("2009-01-05", "00:00:00");
// "As of today" before the gate day, and a day after it, when the block gives the verdict.
const TODAY = at("2009-03-20");
const AFTER = at("2009-04-02");
// The verdict counts up to the gate day's first moment, and #6's entries saved by its end.
const LAST = new Date(at("2009-03-31", "00:00:00").getTime() - 1);
const GATE_DAY_END = new Date(at("2009-04-01", "00:00:00").getTime() - 1);
const SECRET = "whsec_gate_one";

const asOfToday = (leftOut: string[], config = CONFIG): GateOneInput => ({
  start: START,
  asOf: TODAY,
  lastAskedDay: "2009-03-20",
  lastEnteredAt: TODAY,
  leftOut,
  config,
});
const verdict = (leftOut: string[], config = CONFIG): GateOneInput => ({
  start: START,
  asOf: LAST,
  lastAskedDay: "2009-03-31",
  lastEnteredAt: GATE_DAY_END,
  leftOut,
  config,
});

const TODAY_COUNTS: GateOneCounts = {
  // ana ben jon kim lou max ned pam by Plaid, hal by an upload after the tenth link (max's).
  linked: { people: 9, plaid: 8, uploadOnly: 1, uploaders: 2, tenthPlaidLinkAt: at("2009-02-01") },
  // 14 days past their link: all but pam. Yes: ana, hal; practice: ned; AI: lou (not counted).
  approved: { cohort: 8, approved: 3, yes: 2, didItThemselves: 1, practice: 1, aiProposals: 1 },
  // 30 days past their link: all but pam. ana and jon opened the app; ben and ned only clicked.
  active: { cohort: 8, active: 4, clickOnly: 2 },
  waitlist: { linked: 9, joined: 4, from: { card: 1, plan: 1, report: 1, unknown: 1 } },
  members: { linked: 9, paid: 1 },
  // The second entry replaced the first; the third was asked after today.
  ownAi: { asked: 12, saidYes: 4, askedOn: "2009-03-01" },
};
const VERDICT_COUNTS: GateOneCounts = {
  ...TODAY_COUNTS,
  // pam is 14 days past her link by then; she said yes to nothing.
  approved: { ...TODAY_COUNTS.approved, cohort: 9 },
  // kim joined on 2009-03-25, from the card.
  waitlist: { linked: 9, joined: 5, from: { card: 2, plan: 1, report: 1, unknown: 1 } },
  // The entry asked on 2009-03-25 replaced the second; the one asked after the gate day never
  // counts, and nor does the one saved after the gate day about a day before it.
  ownAi: { asked: 20, saidYes: 2, askedOn: "2009-03-25" },
};

describe("Gate 1 before the founders set its days", () => {
  it("reads nothing and shows no numbers", async () => {
    // A client that fails on any use: with a day unset, loadGateOne never touches the database.
    // Its own days, not the shipped config's: the founders set those.
    const client = new Proxy({} as PrismaClient, {
      get() {
        throw new Error("read the database");
      },
    });
    for (const days of [
      { startDay: null, gateDay: null },
      { startDay: "2009-01-05", gateDay: null },
      { startDay: null, gateDay: "2009-03-31" },
    ]) {
      expect(
        await loadGateOne({ client, config: { ...CONFIG, ...days } }),
        JSON.stringify(days),
      ).toEqual({ kind: "unset" });
    }
    expect(await loadGateOne({ client, config: { ...CONFIG, startDay: "2009-04-01" } })).toEqual({
      kind: "invalid",
    });
  });
});

describe.runIf(url)("Gate 1's six numbers against a real database", () => {
  let client: PrismaClient;
  const suffix = crypto.randomUUID().slice(0, 8);
  const users: string[] = [];
  const answers: string[] = [];
  const id: Record<string, string> = {};
  const linkedAt: Record<string, Date> = {};
  const mark = { gate1: suffix };
  let items = 0;

  const person = async (
    name: string,
    {
      email = `gate1-${name}-${suffix}@example.com`,
      role = "user" as "user" | "admin",
      userId = "",
    } = {},
  ) => {
    const user = await client.user.create({
      data: { ...(userId ? { id: userId } : {}), email, role },
    });
    users.push(user.id);
    id[name] = user.id;
    return user.id;
  };
  const event = (
    userId: string,
    name: string,
    when: Date,
    properties: Prisma.InputJsonObject = {},
  ) => client.analyticsEvent.create({ data: { userId, name, properties, createdAt: when } });
  const audit = (
    event: string,
    when: Date,
    metadata: Prisma.InputJsonObject,
    who: { actorId?: string | null; actorType?: "user" | "system"; target?: [string, string] },
  ) =>
    client.auditLog.create({
      data: {
        actorId: who.actorId ?? null,
        actorType: who.actorType ?? (who.actorId ? "user" : "system"),
        event,
        targetType: who.target?.[0] ?? null,
        targetId: who.target?.[1] ?? null,
        metadata: { ...metadata, ...mark },
        createdAt: when,
      },
    });
  // A bank link as the app records it: item_linked in the audit log, link_succeeded in analytics.
  const link = async (userId: string, when: Date, { demo = false, event: tracked = true } = {}) => {
    await audit(
      "item_linked",
      when,
      demo ? { institution: "Demo Bank", demo: true } : { institution: "Gate Bank" },
      { actorId: userId, target: ["plaid_item", `item-${suffix}-${++items}`] },
    );
    if (tracked) {
      await event(userId, "link_succeeded", when, {
        institution: demo ? "Demo Bank" : "Gate Bank",
        ...(demo ? { demo: true } : {}),
      });
    }
  };
  const linkedPerson = async (
    name: string,
    day: string,
    options: Parameters<typeof person>[1] = {},
  ) => {
    const userId = await person(name, options);
    linkedAt[name] = at(day);
    await link(userId, at(day));
    return userId;
  };
  const answer = (userId: string, when: Date, metadata: Prisma.InputJsonObject) =>
    audit(
      "decision_made",
      when,
      { changed_options: false, ...metadata },
      {
        actorId: userId,
        target: ["finding", `finding-${suffix}`],
      },
    );
  // A move as step 309's pipeline records it: its plan, with the grant of the AI that proposed it
  // (null when the person did), then the person's yes, which doesn't say who proposed it.
  const planned = (userId: string, when: Date, action: string, grantId: string | null) =>
    audit(
      "connector_action_planned",
      when,
      {
        connector: "gate1",
        action,
        kind: "transfer",
        cents: 2500,
        dry_run: true,
        grant_id: grantId,
      },
      { actorId: userId, target: ["user", userId] },
    );
  const approval = (
    userId: string,
    when: Date,
    action: string,
    metadata: Prisma.InputJsonObject = {},
  ) =>
    audit(
      "connector_action_approved",
      when,
      { connector: "gate1", action, cents: 2500, run_at: when.toISOString(), ...metadata },
      {
        actorId: userId,
        target: ["user", userId],
      },
    );
  const pageView = (userId: string, when: Date) =>
    client.activityEvent.create({
      data: {
        userId,
        visitId: `gate1-${suffix}`,
        kind: "page_view",
        path: "/report",
        createdAt: when,
      },
    });
  const join = async (userId: string, when: Date, from: string | null) => {
    await client.janeCashWaitlistEntry.create({ data: { userId, joinedAt: when } });
    if (from) await audit("jane_cash_waitlist_joined", when, { from }, { actorId: userId });
  };
  const ownAi = async (asked: number, saidYes: number, askedOn: string, enteredAt: Date) => {
    const row = await client.gateOneAiAnswer.create({
      data: { asked, saidYes, askedOn: at(askedOn, "00:00:00"), enteredAt },
    });
    answers.push(row.id);
  };
  const checkout = (userId: string, sessionId: string, livemode: boolean) => {
    const body = JSON.stringify({
      type: "checkout.session.completed",
      livemode,
      data: {
        object: {
          id: sessionId,
          client_reference_id: userId,
          amount_total: 4900,
          payment_status: "paid",
        },
      },
    });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
    return new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      body,
      headers: { "stripe-signature": `t=${t},v1=${v1}` },
    });
  };

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    vi.stubEnv("ADMIN_EMAILS", `gate1-fay-${suffix}@example.com`);
    vi.stubEnv("FOUNDER_EMAILS", `gate1-eve-${suffix}@example.com`);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
    // No event leaves the machine.
    vi.stubEnv("POSTHOG_KEY", "");

    // Bank links, in order. oli linked before the start day: his link uses one of Plaid's ten, but
    // he isn't counted. The team's links use theirs too: dee is an admin, eve a founder
    // (FOUNDER_EMAILS), fay on ADMIN_EMAILS.
    await linkedPerson("oli", "2008-12-20");
    await linkedPerson("dee", "2009-01-06", { role: "admin" });
    await linkedPerson("eve", "2009-01-07");
    await linkedPerson("fay", "2009-01-08");
    // cy only ever linked the demo bank: not counted, and not one of Plaid's ten.
    const cy = await person("cy");
    await link(cy, at("2009-01-09"), { demo: true });
    const ana = await linkedPerson("ana", "2009-01-10");
    const ben = await linkedPerson("ben", "2009-01-11");
    const jon = await linkedPerson("jon", "2009-01-12");
    const kim = await linkedPerson("kim", "2009-01-13");
    const lou = await linkedPerson("lou", "2009-01-14");
    // A trial person's link (they'd use the simulated bank; this one didn't) and a trial address.
    const trial = await person("trial", { userId: `trial_gate1_${suffix}` });
    await link(trial, at("2009-01-15"));
    const tia = await person("tia", { email: `gate1-tia-${suffix}@try.jane.invalid` });
    await event(tia, "link_succeeded", at("2009-01-16"), { institution: "Gate Bank" });
    // max's link is Plaid's tenth: statement uploads count from then on.
    const max = await linkedPerson("max", "2009-02-01");
    const ned = await linkedPerson("ned", "2009-02-02");
    const pam = await linkedPerson("pam", "2009-03-15");

    // ben disconnected: his bank and accounts are gone; the events and the audit log stay.
    await audit(
      "item_removed",
      at("2009-02-20"),
      { user_id: ben, reason: "user_disconnected" },
      {
        actorId: ben,
        target: ["plaid_item", `item-${suffix}-ben`],
      },
    );

    // Uploads: gus's statement came before the tenth link, so it doesn't count him; hal's came
    // after, so it does. ivy uploaded only a positions file.
    const gus = await person("gus");
    await event(gus, "upload_succeeded", at("2009-01-20"), { format: "chase_csv", rows: 40 });
    const hal = await person("hal");
    linkedAt.hal = at("2009-02-03");
    await event(hal, "upload_succeeded", at("2009-02-03"), { format: "chase_csv", rows: 40 });
    const ivy = await person("ivy");
    await event(ivy, "upload_succeeded", at("2009-02-04"), { format: "positions_csv", rows: 3 });

    // #2, within 14 days of each link.
    await answer(ana, at("2009-01-12"), {
      choice: "yes",
      source: "card",
      decision_id: `d-ana-${suffix}`,
    });
    // ben's account is read-only: his yes was recorded as "diy", and he marked a saving said yes.
    await answer(ben, at("2009-01-13"), {
      choice: "diy",
      source: "card",
      decision_id: `d-ben-${suffix}`,
    });
    await audit(
      "saving_state_changed",
      at("2009-01-14"),
      { key: "k", from: null, to: "said_yes", cents: 900 },
      {
        actorId: ben,
        target: ["suggestion_outcome", `outcome-${suffix}-ben`],
      },
    );
    // jon picked in the chat, then took it back.
    await answer(jon, at("2009-01-13"), {
      choice: "yes",
      source: "chat",
      decision_id: `d-jon-${suffix}`,
    });
    await audit(
      "decision_undone",
      at("2009-01-14"),
      { decision_id: `d-jon-${suffix}`, source: "chat" },
      {
        actorId: jon,
        target: ["finding", `finding-${suffix}`],
      },
    );
    // kim's yeses were a standing rule's and autopilot's; her practice move was cancelled.
    await answer(kim, at("2009-01-14"), {
      choice: "yes",
      source: "rule",
      decision_id: `d-kim1-${suffix}`,
    });
    await answer(kim, at("2009-01-15"), {
      choice: "yes",
      source: "auto",
      decision_id: `d-kim2-${suffix}`,
    });
    await planned(kim, at("2009-01-15", "10:00:00"), `act-kim-${suffix}`, null);
    await approval(kim, at("2009-01-15"), `act-kim-${suffix}`, { practice: true });
    await audit(
      "connector_action_cancelled",
      at("2009-01-16"),
      { action: `act-kim-${suffix}` },
      {
        actorId: kim,
        target: ["user", kim],
      },
    );
    // lou: the system marked a saving of hers done (not her), and she approved her AI's proposal.
    await audit(
      "saving_state_changed",
      at("2009-01-16"),
      { key: "k", from: "said_yes", to: "done", cents: 900, user_id: lou },
      {
        target: ["suggestion_outcome", `outcome-${suffix}-lou`],
      },
    );
    await planned(lou, at("2009-01-17", "10:00:00"), `act-lou-${suffix}`, `grant-${suffix}`);
    await approval(lou, at("2009-01-17"), `act-lou-${suffix}`);
    // max said yes, but 19 days after his link.
    await answer(max, at("2009-02-20"), {
      choice: "yes",
      source: "card",
      decision_id: `d-max-${suffix}`,
    });
    // ned approved a practice sweep move; hal said yes on the plan.
    await planned(ned, at("2009-02-05", "10:00:00"), `act-ned-${suffix}`, null);
    await approval(ned, at("2009-02-05"), `act-ned-${suffix}`, { practice: true });
    await answer(hal, at("2009-02-05"), {
      choice: "yes",
      source: "plan",
      decision_id: `d-hal-${suffix}`,
    });

    // #3, on days 23 to 30 after each link.
    await pageView(ana, plus(linkedAt.ana, 25));
    await event(ben, "digest_clicked", plus(linkedAt.ben, 24));
    await event(jon, "report_viewed", plus(linkedAt.jon, 26));
    await event(kim, "decision_yes", plus(linkedAt.kim, 25), { source: "rule" });
    await event(kim, "decision_no", plus(linkedAt.kim, 25), { source: "auto" });
    for (const name of ["digest_sent", "daily_report_sent", "alert_emailed", "digest_opened"]) {
      await event(lou, name, plus(linkedAt.lou, 25));
    }
    await event(lou, "chat_message_sent", plus(linkedAt.lou, 26), { grant_id: `grant-${suffix}` });
    await client.digest.create({
      data: {
        userId: lou,
        weekStart: at("2009-02-09", "00:00:00"),
        payload: {},
        emailOpenedAt: plus(linkedAt.lou, 25),
      },
    });
    await pageView(max, plus(linkedAt.max, 22));
    await pageView(max, plus(linkedAt.max, 31));
    await client.digest.create({
      data: {
        userId: ned,
        weekStart: at("2009-02-23", "00:00:00"),
        payload: {},
        openedAt: plus(linkedAt.ned, 27),
      },
    });

    // #4: where each joined; hal's join has no audit row; gus and cy aren't linked; kim joined
    // after today.
    await join(ana, at("2009-01-20"), "card");
    await join(max, at("2009-02-10"), "report");
    await join(pam, at("2009-03-16"), "plan");
    await join(hal, at("2009-02-06"), null);
    await join(gus, at("2009-01-21"), "card");
    await join(cy, at("2009-01-22"), "card");
    await join(kim, at("2009-03-25"), "card");

    // #5: ana paid for real, through the webhook; ned's payment was a test-mode one; max reserved.
    const paid = await stripeWebhook(checkout(ana, `cs_live_gate1_${suffix}`, true));
    expect(paid.status).toBe(200);
    await client.membershipIntent.updateMany({
      where: { userId: ana, kind: "paid" },
      data: { createdAt: at("2009-02-15") },
    });
    const test = await stripeWebhook(checkout(ned, `cs_test_gate1_${suffix}`, false));
    expect(test.status).toBe(200);
    expect(await test.json()).toEqual({ received: true });
    await client.membershipIntent.create({
      data: { userId: max, kind: "reserve", createdAt: at("2009-02-20") },
    });

    // #6: the founders' entries; each later one replaces the one before, until the gate day ends.
    await ownAi(10, 2, "2009-02-10", at("2009-02-10", "10:00:00"));
    await ownAi(12, 4, "2009-03-01", at("2009-03-01", "10:00:00"));
    await ownAi(20, 2, "2009-03-25", at("2009-03-25", "10:00:00"));
    await ownAi(30, 30, "2009-04-01", at("2009-04-01", "10:00:00"));
    // Saved after the gate day, about a day before it: the verdict stays as it was.
    await ownAi(7, 7, "2009-03-28", at("2009-04-05", "10:00:00"));
  });

  afterAll(async () => {
    try {
      // With no ids (the setup failed) the filters would be dropped, and every row would go.
      if (users.length > 0) {
        // Audit rows have no tie to the user row: cleared by person and by this run's mark.
        await client.auditLog.deleteMany({
          where: {
            OR: [
              { actorId: { in: users } },
              { targetId: { in: users } },
              { metadata: { path: ["gate1"], equals: suffix } },
            ],
          },
        });
        await client.user.deleteMany({ where: { id: { in: users } } });
      }
      if (answers.length > 0) {
        await client.gateOneAiAnswer.deleteMany({ where: { id: { in: answers } } });
      }
    } finally {
      vi.unstubAllEnvs();
      await client.$disconnect();
    }
  });

  it("starts from a database with no other 2009 links or uploads", async () => {
    // The tenth link and the people counted are across the whole database: a stray row would
    // change them, so say so plainly rather than fail on a number.
    const strayLinks = await client.auditLog.count({
      where: {
        event: "item_linked",
        createdAt: { lte: LAST },
        NOT: { metadata: { path: ["gate1"], equals: suffix } },
      },
    });
    const strayEvents = await client.analyticsEvent.count({
      where: {
        name: { in: ["link_succeeded", "upload_succeeded"] },
        createdAt: { gte: at("2009-01-01", "00:00:00"), lte: LAST },
        userId: { notIn: users },
      },
    });
    expect({ strayLinks, strayEvents }).toEqual({ strayLinks: 0, strayEvents: 0 });
  });

  it("records the live payment and ignores the test-mode one", async () => {
    expect(
      await client.membershipIntent.findMany({
        where: { userId: { in: [id.ana, id.ned, id.max] } },
        select: { userId: true, kind: true, stripeSessionId: true },
        orderBy: { kind: "asc" },
      }),
    ).toEqual(
      expect.arrayContaining([
        { userId: id.ana, kind: "paid", stripeSessionId: `cs_live_gate1_${suffix}` },
        { userId: id.max, kind: "reserve", stripeSessionId: null },
      ]),
    );
    expect(await client.membershipIntent.count({ where: { userId: id.ned } })).toBe(0);
  });

  it("gives the numbers the definitions say, as of today", async () => {
    const leftOut = await gateOneLeftOut({ client });
    // The team and the trial address, by id; the trial id is left out by its prefix.
    expect(leftOut).toEqual(expect.arrayContaining([id.dee, id.eve, id.fay, id.tia]));
    expect(leftOut).not.toContain(id.trial);
    expect(leftOut).not.toContain(id.ana);
    expect(await computeGateOneSql(systemDb("test: gate one", client), asOfToday(leftOut))).toEqual(
      TODAY_COUNTS,
    );
  });

  it("gives the verdict's numbers from the gate day on", async () => {
    const leftOut = await gateOneLeftOut({ client });
    expect(await computeGateOneSql(systemDb("test: gate one", client), verdict(leftOut))).toEqual(
      VERDICT_COUNTS,
    );
  });

  it("counts the team and the trial address when nobody is left out, never a trial id", async () => {
    const counts = await computeGateOneSql(systemDb("test: gate one", client), asOfToday([]));
    // dee, eve, fay and tia besides the nine.
    expect(counts.linked).toEqual({ ...TODAY_COUNTS.linked, people: 13, plaid: 12 });
  });

  it("counts AI-proposal approvals and practice sweep yeses only as the config says", async () => {
    const leftOut = await gateOneLeftOut({ client });
    const sql = (config: GateOneConfig) =>
      computeGateOneSql(systemDb("test: gate one", client), asOfToday(leftOut, config));
    expect((await sql({ ...CONFIG, aiProposalApprovalsCount: true })).approved.approved).toBe(4);
    expect((await sql({ ...CONFIG, practiceSweepYesesCount: false })).approved.approved).toBe(2);
    expect(
      (await sql({ ...CONFIG, practiceSweepYesesCount: false, aiProposalApprovalsCount: true }))
        .approved.approved,
    ).toBe(3);
  });

  it("shows the block's answer as of today, then the verdict", async () => {
    const today = await loadGateOne({ client, now: TODAY, config: CONFIG });
    expect(today).toMatchObject({
      kind: "set",
      startDay: "2009-01-05",
      gateDay: "2009-03-31",
      asOf: TODAY,
      final: false,
      started: true,
      counts: TODAY_COUNTS,
      met: {
        linked: false,
        approved: false,
        active: true,
        waitlist: true,
        members: true,
        ownAi: true,
      },
      pass: { passes: false, othersMet: 4 },
    });

    const after = await loadGateOne({ client, now: AFTER, config: CONFIG });
    expect(after).toMatchObject({
      kind: "set",
      asOf: LAST,
      final: true,
      counts: VERDICT_COUNTS,
      met: {
        linked: false,
        approved: false,
        active: true,
        waitlist: true,
        members: true,
        ownAi: false,
      },
      pass: { passes: false, othersMet: 3 },
    });

    // Counting AI-proposal approvals, #2 is met (4 of 8) and Gate 1 passes with #1 missed, as
    // written; with #1 required it doesn't.
    const counted = { ...CONFIG, aiProposalApprovalsCount: true };
    expect(await loadGateOne({ client, now: TODAY, config: counted })).toMatchObject({
      met: { approved: true },
      pass: { passes: true, othersMet: 4 },
    });
    expect(
      await loadGateOne({
        client,
        now: TODAY,
        config: { ...counted, canPassWithLinkedMissed: false },
      }),
    ).toMatchObject({ pass: { passes: false } });
  });

  it("gives the verdict on the gate day itself, and says when counting hasn't started", async () => {
    // From the gate day's first moment on, the block gives the verdict: the numbers up to the
    // moment before it.
    for (const now of [at("2009-03-31", "00:00:00"), at("2009-03-31", "12:00:00")]) {
      expect(await loadGateOne({ client, now, config: CONFIG }), now.toISOString()).toMatchObject({
        kind: "set",
        asOf: LAST,
        final: true,
        started: true,
        counts: VERDICT_COUNTS,
      });
    }
    // The moment before the gate day is still "as of today".
    expect(await loadGateOne({ client, now: LAST, config: CONFIG })).toMatchObject({
      asOf: LAST,
      final: false,
    });
    // Before the start day nobody is counted yet, and the block says counting hasn't started.
    const early = at("2009-01-03");
    expect(await loadGateOne({ client, now: early, config: CONFIG })).toMatchObject({
      kind: "set",
      asOf: early,
      final: false,
      started: false,
      counts: { linked: { people: 0 }, approved: { cohort: 0 }, ownAi: null },
    });
  });

  it("agrees with the readable definition on one snapshot, with the same people left out", async () => {
    // One consistent snapshot, so tests running alongside can't change the data mid-way.
    await client.$transaction(
      async (tx) => {
        const db = tx as unknown as PrismaClient;
        const rows = await loadGateOneRows({ client: db });
        const leftOut = await gateOneLeftOut({ client: db });
        const inputs: [string, GateOneInput][] = [
          ["as of today", asOfToday(leftOut)],
          ["the verdict", verdict(leftOut)],
          ["nobody left out", asOfToday([])],
          [
            "before the start day",
            {
              ...asOfToday(leftOut),
              asOf: at("2009-01-03"),
              lastAskedDay: "2009-01-03",
              lastEnteredAt: at("2009-01-03"),
            },
          ],
          ["a later start day", { ...asOfToday(leftOut), start: at("2009-02-01", "00:00:00") }],
          [
            "AI approvals counted",
            asOfToday(leftOut, { ...CONFIG, aiProposalApprovalsCount: true }),
          ],
          [
            "practice not counted",
            asOfToday(leftOut, { ...CONFIG, practiceSweepYesesCount: false }),
          ],
          [
            "other days",
            verdict(leftOut, {
              ...CONFIG,
              approveWithinDays: 7,
              activeFromDay: 20,
              activeToDay: 28,
            }),
          ],
        ];
        for (const [name, input] of inputs) {
          expect(await computeGateOneSql(systemDb("test: gate one", db), input), name).toEqual(
            computeGateOne(rows, input),
          );
        }
      },
      { isolationLevel: "RepeatableRead", timeout: 60_000 },
    );
  });
});

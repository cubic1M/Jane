import { describe, expect, it } from "vitest";
import type { GateOneConfig } from "@/config/gate-one";
import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";
import { computeGateOne, dayStart, type GateOneInput, type GateOneRows } from "./gate-one";

// Gate 1's readable definition at the edges of its rules (spec step 299): each window to the
// moment, the groups #2 and #3 count, #6's last day and last moment, and the shapes step 309
// writes a move in. gate-one-edges.integration.test.ts checks the SQL on the same edges.

const DAY = 24 * 60 * 60 * 1000;
const at = (day: string, time = "12:00:00") => new Date(`${day}T${time}Z`);
const plus = (date: Date, days: number, ms = 0) => new Date(date.getTime() + days * DAY + ms);

const CONFIG: GateOneConfig = { ...AS_WRITTEN, startDay: "2010-01-05", gateDay: "2010-04-01" };
const TODAY = at("2010-03-20");
const input = (over: Partial<GateOneInput> = {}): GateOneInput => ({
  start: at("2010-01-05", "00:00:00"),
  asOf: TODAY,
  lastAskedDay: "2010-03-20",
  lastEnteredAt: TODAY,
  leftOut: [],
  config: CONFIG,
  ...over,
});

const none = (): GateOneRows => ({
  events: [],
  audits: [],
  pageViews: [],
  digestClicks: [],
  waitlist: [],
  paid: [],
  ownAi: [],
});

let ids = 0;
const audit = (
  event: string,
  actorId: string | null,
  when: Date,
  metadata: Record<string, unknown> = {},
  target: string | null = null,
): GateOneRows["audits"][number] => ({
  id: `e${String(++ids).padStart(4, "0")}`,
  event,
  actorType: actorId ? "user" : "system",
  actorId,
  targetType: target ? "user" : null,
  targetId: target,
  metadata,
  at: when,
});
const event = (userId: string, name: string, when: Date, properties = {}) => ({
  userId,
  name,
  properties,
  at: when,
});
function link(rows: GateOneRows, userId: string, when: Date, demo = false) {
  rows.audits.push(audit("item_linked", userId, when, demo ? { demo: true } : {}));
  rows.events.push(event(userId, "link_succeeded", when, demo ? { demo: true } : {}));
}
const yes = (userId: string, when: Date) =>
  audit("decision_made", userId, when, {
    choice: "yes",
    source: "card",
    decision_id: `d-${userId}`,
  });

describe("the days, to the moment", () => {
  it("are never in year 0, which Postgres can't store", () => {
    expect(dayStart("0000-01-01")).toBeNull();
    expect(dayStart("0001-01-01")).toEqual(at("0001-01-01", "00:00:00"));
  });

  it("count a link at the start day's first moment, and not one a moment before it", () => {
    const rows = none();
    link(rows, "atStart", at("2010-01-05", "00:00:00"));
    link(rows, "before", at("2010-01-04", "23:59:59.999"));
    expect(computeGateOne(rows, input()).linked).toMatchObject({ people: 1, plaid: 1 });
  });

  it("put people exactly 14 and 30 days past their first link in #2's and #3's groups", () => {
    const rows = none();
    link(rows, "past14", plus(TODAY, -14));
    link(rows, "short14", plus(TODAY, -14, 1));
    link(rows, "past30", plus(TODAY, -30));
    link(rows, "short30", plus(TODAY, -30, 1));
    const c = computeGateOne(rows, input());
    // #2: past14, past30 and short30; #3: past30 only.
    expect(c.approved.cohort).toBe(3);
    expect(c.active.cohort).toBe(1);
  });
});

describe("#2 at its edges", () => {
  it("doesn't count a yes given before the person's first real link, as on the demo bank", () => {
    const rows = none();
    // Tried the demo bank and said yes on sample data, then linked a real bank five days later.
    link(rows, "demoFirst", at("2010-01-10"), true);
    rows.audits.push(yes("demoFirst", at("2010-01-11")));
    link(rows, "demoFirst", at("2010-01-16"));
    // A yes at the very moment of the first link is within the 14 days.
    link(rows, "atLink", at("2010-01-12"));
    rows.audits.push(yes("atLink", at("2010-01-12")));
    expect(computeGateOne(rows, input()).approved).toMatchObject({
      cohort: 2,
      approved: 1,
      yes: 1,
    });
  });

  it("puts the person's own saving states on the did-it-themselves line only for said_yes or done", () => {
    const rows = none();
    const linkedOn = at("2010-01-10");
    const states = { held: "held", notSeen: "not_seen", done: "done", saidYes: "said_yes" };
    for (const [person, to] of Object.entries(states)) {
      link(rows, person, linkedOn);
      rows.audits.push(audit("saving_state_changed", person, plus(linkedOn, 1), { to }));
    }
    expect(computeGateOne(rows, input()).approved).toMatchObject({
      cohort: 4,
      approved: 0,
      didItThemselves: 2,
    });
  });

  // Step 309 records who proposed a move when it is planned: an AI's grant_id is on the plan's
  // audit row, and the yes (connector_action_approved) doesn't say.
  const linkedOn = at("2010-01-10");
  const planned = (person: string, action: string, metadata: Record<string, unknown>) =>
    audit(
      "connector_action_planned",
      person,
      plus(linkedOn, 1),
      { connector: "c", action, kind: "transfer", cents: 500, dry_run: true, ...metadata },
      person,
    );
  const approved = (
    person: string,
    actorId: string | null,
    action: string,
    metadata: Record<string, unknown> = {},
  ) =>
    audit(
      "connector_action_approved",
      actorId,
      plus(linkedOn, 1, 60_000),
      { connector: "c", action, cents: 500, run_at: "2010-01-12T00:00:00.000Z", ...metadata },
      person,
    );

  it("takes an AI's proposal from the move's plan, approved by the person themselves", () => {
    const rows = none();
    for (const p of ["own", "other", "system", "plain", "noPlan"]) link(rows, p, linkedOn);
    rows.audits.push(
      planned("own", "a1", { grant_id: "g1" }),
      approved("own", "own", "a1"),
      // Someone else's yes, or the system's, isn't the person approving their AI's proposal.
      planned("other", "a2", { grant_id: "g2" }),
      approved("other", "own", "a2"),
      planned("system", "a3", { grant_id: "g3" }),
      approved("system", null, "a3"),
      // A move the person planned themselves.
      planned("plain", "a4", { grant_id: null }),
      approved("plain", "plain", "a4"),
      // A yes whose plan isn't on record says nothing of an AI.
      approved("noPlan", "noPlan", "a5", { grant_id: "g5" }),
    );
    const counted = (config: GateOneConfig) => computeGateOne(rows, input({ config })).approved;
    expect(counted(CONFIG)).toMatchObject({ cohort: 5, approved: 0, aiProposals: 1 });
    expect(counted({ ...CONFIG, aiProposalApprovalsCount: true })).toMatchObject({
      approved: 1,
      aiProposals: 1,
    });
  });

  it("marks a practice sweep move from its plan as well as its approval", () => {
    const rows = none();
    for (const p of ["onPlan", "onYes", "aiPractice"]) link(rows, p, linkedOn);
    rows.audits.push(
      planned("onPlan", "p1", { grant_id: null, practice: true }),
      approved("onPlan", "onPlan", "p1"),
      approved("onYes", "onYes", "p2", { practice: true }),
      // A practice move is on the practice line, even when an AI's grant planned it.
      planned("aiPractice", "p3", { grant_id: "g3", practice: true }),
      approved("aiPractice", "aiPractice", "p3"),
    );
    expect(computeGateOne(rows, input()).approved).toMatchObject({
      cohort: 3,
      approved: 3,
      practice: 3,
      aiProposals: 0,
    });
  });
});

describe("#3 at its edges", () => {
  it("counts a digest click from the first moment of day 23 to the last of day 30, no other", () => {
    const rows = none();
    const linkedOn = at("2010-01-10");
    for (const p of ["day23", "day30", "outside"]) link(rows, p, linkedOn);
    rows.digestClicks.push({ userId: "day23", at: plus(linkedOn, 23) });
    rows.events.push(event("day30", "digest_clicked", plus(linkedOn, 30)));
    rows.events.push(event("outside", "digest_clicked", plus(linkedOn, 23, -1)));
    rows.digestClicks.push({ userId: "outside", at: plus(linkedOn, 30, 1) });
    expect(computeGateOne(rows, input()).active).toEqual({ cohort: 3, active: 2, clickOnly: 2 });
  });
});

describe("#1, #4 and #6 at their edges", () => {
  it("counts a person with a Plaid link and a later statement upload as through Plaid", () => {
    const rows = none();
    const tenth = at("2010-01-20");
    for (let i = 0; i < 10; i++) {
      rows.audits.push(audit("item_linked", `other${i}`, plus(tenth, -i)));
    }
    rows.events.push(
      event("plaidUp", "link_succeeded", at("2010-01-08")),
      event("plaidUp", "upload_succeeded", at("2010-02-01"), { format: "csv" }),
    );
    expect(computeGateOne(rows, input()).linked).toEqual({
      people: 1,
      plaid: 1,
      uploadOnly: 0,
      uploaders: 1,
      tenthPlaidLinkAt: tenth,
    });
  });

  it("places a join only from a join row made by the moment counted", () => {
    const rows = none();
    link(rows, "late", at("2010-01-10"));
    rows.waitlist.push({ userId: "late", joinedAt: plus(TODAY, 0, -1) });
    rows.audits.push(
      audit("jane_cash_waitlist_joined", "late", plus(TODAY, 0, 1), { from: "report" }),
    );
    expect(computeGateOne(rows, input()).waitlist.from).toEqual({
      card: 0,
      plan: 0,
      report: 0,
      unknown: 1,
    });
    expect(computeGateOne(rows, input({ asOf: plus(TODAY, 1) })).waitlist.from.report).toBe(1);
  });

  it("takes a #6 entry asked on the last day that counts, and none saved after the last moment", () => {
    const rows = none();
    const entry = (id: string, asked: number, askedOn: string, enteredAt: Date) => ({
      id,
      asked,
      saidYes: 1,
      askedOn,
      enteredAt,
    });
    rows.ownAi.push(
      entry("e1", 10, "2010-03-10", at("2010-03-10")),
      // Asked today and saved this morning: the latest.
      entry("e2", 12, "2010-03-20", at("2010-03-20", "09:00:00")),
    );
    expect(computeGateOne(rows, input()).ownAi).toEqual({
      asked: 12,
      saidYes: 1,
      askedOn: "2010-03-20",
    });
    // Saved a moment after the last moment counted: not yet.
    rows.ownAi.push(entry("e3", 14, "2010-03-15", plus(TODAY, 0, 1)));
    expect(computeGateOne(rows, input()).ownAi?.asked).toBe(12);
    expect(computeGateOne(rows, input({ lastEnteredAt: plus(TODAY, 0, 1) })).ownAi?.asked).toBe(14);
  });
});

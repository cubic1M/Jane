import { describe, expect, it } from "vitest";
import { GATE_ONE, type GateOneConfig } from "@/config/gate-one";
import { AS_WRITTEN } from "@/lib/__fixtures__/gate-one";
import {
  computeGateOne,
  dayStart,
  GATE_ONE_NUMBERS,
  gateOneDays,
  gateOneMet,
  gateOnePasses,
  jsonText,
  shareMet,
  type GateOneCounts,
  type GateOneMet,
  type GateOneRows,
} from "./gate-one";

// Gate 1's readable definition (spec step 299): the days, each number's rules and the pass rule,
// on rows made here. The SQL is checked against this in gate-one.integration.test.ts.

const DAY = 24 * 60 * 60 * 1000;
const at = (day: string, time = "12:00:00") => new Date(`${day}T${time}Z`);
const plus = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

const CONFIG: GateOneConfig = { ...AS_WRITTEN, startDay: "2010-01-05", gateDay: "2010-04-01" };
const input = (over: Partial<Parameters<typeof computeGateOne>[1]> = {}) => ({
  start: at("2010-01-05", "00:00:00"),
  asOf: at("2010-03-20"),
  lastAskedDay: "2010-03-20",
  lastEnteredAt: at("2010-03-20"),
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
  more: { actorType?: string; targetType?: string | null; targetId?: string | null } = {},
): GateOneRows["audits"][number] => ({
  id: `a${String(++ids).padStart(4, "0")}`,
  event,
  actorType: more.actorType ?? (actorId ? "user" : "system"),
  actorId,
  targetType: more.targetType ?? null,
  targetId: more.targetId ?? null,
  metadata,
  at: when,
});
const event = (userId: string, name: string, when: Date, properties = {}) => ({
  userId,
  name,
  properties,
  at: when,
});
// A real bank link: the security log's item_linked and the analytics event.
function link(rows: GateOneRows, userId: string, when: Date, demo = false) {
  rows.audits.push(audit("item_linked", userId, when, demo ? { demo: true } : {}));
  rows.events.push(event(userId, "link_succeeded", when, demo ? { demo: true } : {}));
}
// Nine other people's real links before `when`, so the tenth is theirs at `when`.
function tenthLinkAt(rows: GateOneRows, when: Date) {
  for (let i = 1; i <= 9; i++) rows.audits.push(audit("item_linked", `other${i}`, plus(when, -i)));
  rows.audits.push(audit("item_linked", "other10", when));
}

describe("the days", () => {
  it("are unset until the founders set both, and then real days with the start first", () => {
    expect(gateOneDays({ startDay: null, gateDay: null })).toEqual({ kind: "unset" });
    expect(gateOneDays({ startDay: "2010-01-05", gateDay: null })).toEqual({ kind: "unset" });
    expect(gateOneDays({ startDay: null, gateDay: "2010-04-01" })).toEqual({ kind: "unset" });
    for (const [startDay, gateDay] of [
      ["2010-02-30", "2010-04-01"],
      ["2010-1-5", "2010-04-01"],
      ["2010-01-05", "April 1"],
      ["2010-04-01", "2010-04-01"],
      ["2010-04-02", "2010-04-01"],
    ]) {
      expect(gateOneDays({ startDay, gateDay }), `${startDay} ${gateDay}`).toEqual({
        kind: "invalid",
      });
    }
    expect(gateOneDays({ startDay: "2010-01-05", gateDay: "2010-04-01" })).toEqual({
      kind: "set",
      startDay: "2010-01-05",
      gateDay: "2010-04-01",
      start: at("2010-01-05", "00:00:00"),
      gate: at("2010-04-01", "00:00:00"),
    });
  });

  it("are read as real calendar days", () => {
    expect(dayStart("2012-02-29")).toEqual(at("2012-02-29", "00:00:00"));
    expect(dayStart("2011-02-29")).toBeNull();
    expect(dayStart("2011-13-01")).toBeNull();
    expect(dayStart(" 2011-01-01")).toBeNull();
  });

  // The config is the founders' to set: it holds both days unset, or both set and real.
  it("in the config are both unset or both real days, never half or wrong", () => {
    expect(gateOneDays(GATE_ONE).kind).not.toBe("invalid");
    expect(GATE_ONE.startDay === null).toBe(GATE_ONE.gateDay === null);
  });
});

describe("JSON read as Postgres's ->> reads it", () => {
  it("gives text, or null for nothing", () => {
    expect(jsonText(undefined)).toBeNull();
    expect(jsonText(null)).toBeNull();
    expect(jsonText("yes")).toBe("yes");
    expect(jsonText(true)).toBe("true");
    expect(jsonText(4)).toBe("4");
  });
});

describe("#1 linked users", () => {
  it("are real people dated by their first real link, from the start day, left-out people aside", () => {
    const rows = none();
    link(rows, "ana", at("2010-01-10"));
    link(rows, "ana", at("2010-02-10"));
    link(rows, "early", at("2010-01-04")); // before the start day
    link(rows, "early", at("2010-01-20")); // a later link doesn't bring them in
    link(rows, "demo", at("2010-01-11"), true); // the demo bank only
    link(rows, "trial_abc", at("2010-01-12"));
    link(rows, "team", at("2010-01-13"));
    link(rows, "later", at("2010-03-21")); // after the moment counted
    const c = computeGateOne(rows, input({ leftOut: ["team"] }));
    expect(c.linked).toEqual({
      people: 1,
      plaid: 1,
      uploadOnly: 0,
      uploaders: 0,
      tenthPlaidLinkAt: null,
    });
  });

  it("take statement uploads only once Plaid's ten trial links are used, never positions files", () => {
    const rows = none();
    tenthLinkAt(rows, at("2010-02-01"));
    rows.events.push(
      event("before", "upload_succeeded", at("2010-01-31"), { format: "csv" }),
      event("after", "upload_succeeded", at("2010-02-01"), { format: "csv" }),
      event("positions", "upload_succeeded", at("2010-02-02"), { format: "positions_fidelity" }),
      event("both", "upload_succeeded", at("2010-01-20"), { format: "csv" }),
      event("both", "upload_succeeded", at("2010-02-03"), { format: "ofx" }),
    );
    const c = computeGateOne(rows, input());
    // "after" (on the tenth link's moment) and "both" (dated by the upload after it).
    expect(c.linked).toEqual({
      people: 2,
      plaid: 0,
      uploadOnly: 2,
      uploaders: 3,
      tenthPlaidLinkAt: at("2010-02-01"),
    });
  });

  it("count the team's links toward the ten, but not the demo bank's or a trial person's", () => {
    const rows = none();
    tenthLinkAt(rows, at("2010-02-01"));
    rows.audits.push(audit("item_linked", "d", at("2010-01-02"), { demo: true }));
    rows.audits.push(audit("item_linked", "trial_x", at("2010-01-03")));
    expect(computeGateOne(rows, input()).linked.tenthPlaidLinkAt).toEqual(at("2010-02-01"));
    // A link after the moment counted isn't one yet.
    expect(computeGateOne(rows, input({ asOf: at("2010-01-31") })).linked.tenthPlaidLinkAt).toBe(
      null,
    );
  });
});

describe("#2 approved a move", () => {
  const linkedOn = at("2010-01-10");
  const yes = (userId: string, when: Date, more: Record<string, unknown> = {}) =>
    audit("decision_made", userId, when, { choice: "yes", source: "card", ...more });

  it("counts a person's own yes within 14 days of linking, of people 14 days past it", () => {
    const rows = none();
    for (const p of ["ok", "edge", "late", "fresh"]) link(rows, p, linkedOn);
    link(rows, "new", at("2010-03-10"));
    rows.audits.push(
      yes("ok", plus(linkedOn, 2)),
      yes("edge", plus(linkedOn, 14)),
      yes("late", plus(plus(linkedOn, 14), 1 / DAY)),
      yes("new", at("2010-03-11")),
    );
    // "new" isn't 14 days past linking yet; "late" said yes a moment after the 14 days.
    const c = computeGateOne(rows, input());
    expect(c.approved).toMatchObject({ cohort: 4, approved: 2, yes: 2 });
  });

  it("leaves out an undone yes, a standing rule's, autopilot's and a system row", () => {
    const rows = none();
    link(rows, "p", linkedOn);
    rows.audits.push(
      yes("p", plus(linkedOn, 1), { source: "chat", decision_id: "d1" }),
      audit("decision_undone", "p", plus(linkedOn, 2), { decision_id: "d1", source: "chat" }),
      yes("p", plus(linkedOn, 3), { source: "rule", decision_id: "d2" }),
      yes("p", plus(linkedOn, 4), { source: "auto", decision_id: "d3" }),
      audit("decision_made", null, plus(linkedOn, 5), { choice: "yes", source: "card" }),
    );
    expect(computeGateOne(rows, input()).approved).toMatchObject({ approved: 0, yes: 0 });
    // An undo after the moment counted hasn't happened yet.
    const undoneLater = none();
    link(undoneLater, "p", linkedOn);
    undoneLater.audits.push(
      yes("p", plus(linkedOn, 1), { decision_id: "d9" }),
      audit("decision_undone", "p", at("2010-03-25"), { decision_id: "d9" }),
    );
    expect(computeGateOne(undoneLater, input()).approved.approved).toBe(1);
  });

  it("shows diy answers and the person's own saving states as did-it-themselves, not counted", () => {
    const rows = none();
    for (const p of ["diy", "state", "system"]) link(rows, p, linkedOn);
    rows.audits.push(
      audit("decision_made", "diy", plus(linkedOn, 1), { choice: "diy", source: "card" }),
      audit("saving_state_changed", "state", plus(linkedOn, 1), { to: "said_yes" }),
      audit("saving_state_changed", "state", plus(linkedOn, 2), { to: "held" }),
      audit("saving_state_changed", null, plus(linkedOn, 1), { to: "done", user_id: "system" }),
    );
    expect(computeGateOne(rows, input()).approved).toMatchObject({
      cohort: 3,
      approved: 0,
      didItThemselves: 2,
    });
  });

  it("counts practice sweep and AI-proposal approvals only as the config says, each on its line", () => {
    const rows = none();
    for (const p of ["practice", "cancelled", "ai", "aiByRule"]) link(rows, p, linkedOn);
    // As step 309 writes them: who proposed a move (an AI's grant) is on its plan, not its yes.
    const planned = (target: string, action: string, grantId: string | null) =>
      audit(
        "connector_action_planned",
        target,
        plus(linkedOn, 1),
        { connector: "c", action, kind: "transfer", cents: 500, dry_run: true, grant_id: grantId },
        { targetType: "user", targetId: target },
      );
    const approved = (target: string, actorId: string | null, metadata: Record<string, unknown>) =>
      audit(
        "connector_action_approved",
        actorId,
        plus(linkedOn, 1.5),
        { connector: "c", cents: 500, run_at: "2010-01-12T00:00:00.000Z", ...metadata },
        { targetType: "user", targetId: target },
      );
    rows.audits.push(
      approved("practice", null, { practice: true, action: "a1" }),
      approved("cancelled", "cancelled", { practice: true, action: "a2" }),
      audit("connector_action_cancelled", "cancelled", plus(linkedOn, 2), { action: "a2" }),
      planned("ai", "a3", "g1"),
      approved("ai", "ai", { action: "a3" }),
      planned("aiByRule", "a4", "g2"),
      approved("aiByRule", null, { action: "a4" }),
    );
    const lines = { practice: 1, aiProposals: 1 };
    const counted = (over: Partial<GateOneConfig>) =>
      computeGateOne(rows, input({ config: { ...CONFIG, ...over } })).approved;
    expect(counted({})).toMatchObject({ ...lines, approved: 1 });
    expect(counted({ practiceSweepYesesCount: false })).toMatchObject({ ...lines, approved: 0 });
    expect(counted({ aiProposalApprovalsCount: true })).toMatchObject({ ...lines, approved: 2 });
  });
});

describe("#3 active in days 23-30", () => {
  const linkedOn = at("2010-01-10");

  it("counts a page view or their own event on days 23 to 30, of people 30 days past linking", () => {
    const rows = none();
    for (const p of ["d23", "d30", "d22", "d31", "event", "rule", "grant", "system"]) {
      link(rows, p, linkedOn);
    }
    link(rows, "new", at("2010-03-01"));
    rows.pageViews.push(
      { userId: "d23", at: plus(linkedOn, 23) },
      { userId: "d30", at: plus(linkedOn, 30) },
      { userId: "d22", at: plus(linkedOn, 22) },
      { userId: "d31", at: plus(linkedOn, 31) },
    );
    rows.events.push(
      event("event", "report_viewed", plus(linkedOn, 25)),
      event("rule", "decision_yes", plus(linkedOn, 25), { source: "rule" }),
      event("rule", "decision_no", plus(linkedOn, 25), { source: "auto" }),
      event("grant", "chat_message_sent", plus(linkedOn, 25), { grant_id: "g1" }),
      event("system", "digest_sent", plus(linkedOn, 25)),
      event("system", "digest_opened", plus(linkedOn, 25)),
    );
    expect(computeGateOne(rows, input()).active).toEqual({ cohort: 8, active: 3, clickOnly: 0 });
  });

  it("shows people active only through a digest click on a line of their own", () => {
    const rows = none();
    for (const p of ["clicked", "opened", "both"]) link(rows, p, linkedOn);
    rows.digestClicks.push({ userId: "clicked", at: plus(linkedOn, 24) });
    rows.events.push(
      event("opened", "digest_clicked", plus(linkedOn, 24)),
      event("both", "digest_clicked", plus(linkedOn, 24)),
    );
    rows.pageViews.push({ userId: "both", at: plus(linkedOn, 24) });
    expect(computeGateOne(rows, input()).active).toEqual({ cohort: 3, active: 3, clickOnly: 2 });
  });
});

describe("#4, #5 and #6", () => {
  it("count waitlist joins and paid memberships of linked people, and where each joined", () => {
    const rows = none();
    for (const p of ["card", "none", "late", "paid"]) link(rows, p, at("2010-01-10"));
    rows.waitlist.push(
      { userId: "card", joinedAt: at("2010-01-20") },
      { userId: "none", joinedAt: at("2010-01-20") },
      { userId: "late", joinedAt: at("2010-03-21") },
      { userId: "notLinked", joinedAt: at("2010-01-20") },
    );
    rows.audits.push(
      audit("jane_cash_waitlist_joined", "card", at("2010-01-20"), { from: "card" }),
      audit("jane_cash_waitlist_joined", "card", at("2010-01-21"), { from: "plan" }),
    );
    rows.paid.push(
      { userId: "paid", at: at("2010-02-01") },
      { userId: "late", at: at("2010-03-21") },
    );
    const c = computeGateOne(rows, input());
    expect(c.waitlist).toEqual({
      linked: 4,
      joined: 2,
      from: { card: 1, plan: 0, report: 0, unknown: 1 },
    });
    expect(c.members).toEqual({ linked: 4, paid: 1 });
  });

  it("takes the founders' latest #6 entry, asked by the last day that counts", () => {
    const rows = none();
    const entry = (
      id: string,
      asked: number,
      saidYes: number,
      askedOn: string,
      entered: string,
    ) => ({
      id,
      asked,
      saidYes,
      askedOn,
      enteredAt: at(entered),
    });
    rows.ownAi.push(
      entry("e1", 10, 2, "2010-02-10", "2010-02-10"),
      entry("e2", 12, 4, "2010-03-01", "2010-03-01"),
      entry("e3", 20, 2, "2010-03-25", "2010-03-25"),
    );
    expect(computeGateOne(rows, input()).ownAi).toEqual({
      asked: 12,
      saidYes: 4,
      askedOn: "2010-03-01",
    });
    // An entry made later about an earlier day replaces the one before it.
    rows.ownAi.push(entry("e4", 8, 1, "2010-02-20", "2010-03-15"));
    expect(computeGateOne(rows, input()).ownAi).toEqual({
      asked: 8,
      saidYes: 1,
      askedOn: "2010-02-20",
    });
    expect(
      computeGateOne(
        rows,
        input({ lastAskedDay: "2010-04-01", lastEnteredAt: at("2010-04-01", "23:59:59.999") }),
      ).ownAi?.asked,
    ).toBe(20);
    expect(computeGateOne(none(), input()).ownAi).toBeNull();
  });
});

describe("met", () => {
  const counts = (over: Partial<GateOneCounts> = {}): GateOneCounts => ({
    linked: { people: 100, plaid: 100, uploadOnly: 0, uploaders: 0, tenthPlaidLinkAt: null },
    approved: { cohort: 10, approved: 4, yes: 4, didItThemselves: 0, practice: 0, aiProposals: 0 },
    active: { cohort: 10, active: 3, clickOnly: 0 },
    waitlist: { linked: 10, joined: 2, from: { card: 2, plan: 0, report: 0, unknown: 0 } },
    members: { linked: 20, paid: 1 },
    ownAi: { asked: 4, saidYes: 1, askedOn: "2010-03-01" },
    ...over,
  });

  it("is each number at its target or above", () => {
    expect(gateOneMet(counts(), CONFIG)).toEqual({
      linked: true,
      approved: true,
      active: true,
      waitlist: true,
      members: true,
      ownAi: true,
    });
    expect(
      gateOneMet(
        counts({
          linked: { people: 99, plaid: 99, uploadOnly: 0, uploaders: 0, tenthPlaidLinkAt: null },
          members: { linked: 21, paid: 1 },
          ownAi: { asked: 5, saidYes: 1, askedOn: "2010-03-01" },
        }),
        CONFIG,
      ),
    ).toMatchObject({ linked: false, members: false, ownAi: false });
  });

  it("isn't, for a share with nobody to count yet", () => {
    expect(shareMet(0, 0, 0)).toBe(false);
    expect(shareMet(2, 5, 40)).toBe(true);
    expect(shareMet(39, 100, 40)).toBe(false);
    const empty = gateOneMet(
      counts({
        approved: {
          cohort: 0,
          approved: 0,
          yes: 0,
          didItThemselves: 0,
          practice: 0,
          aiProposals: 0,
        },
        active: { cohort: 0, active: 0, clickOnly: 0 },
        waitlist: { linked: 0, joined: 0, from: { card: 0, plan: 0, report: 0, unknown: 0 } },
        members: { linked: 0, paid: 0 },
        ownAi: { asked: 0, saidYes: 0, askedOn: "2010-03-01" },
      }),
      { ...CONFIG, shareTargets: { approved: 0, active: 0, waitlist: 0, members: 0, ownAi: 0 } },
    );
    expect(empty).toMatchObject({
      approved: false,
      active: false,
      waitlist: false,
      members: false,
      ownAi: false,
    });
    expect(gateOneMet(counts({ ownAi: null }), CONFIG).ownAi).toBe(false);
  });
});

// Every one of the 64 ways the six numbers can be met or not.
const ALL_64: GateOneMet[] = Array.from(
  { length: 64 },
  (_, bits) =>
    Object.fromEntries(GATE_ONE_NUMBERS.map((n, i) => [n, Boolean(bits & (1 << i))])) as GateOneMet,
);
const metCount = (met: GateOneMet, numbers: (keyof GateOneMet)[]) =>
  numbers.filter((n) => met[n]).length;

describe("the pass rule", () => {
  it("passes on #2 and at least three of the other five, for all 64 combinations", () => {
    expect(new Set(ALL_64.map((m) => JSON.stringify(m))).size).toBe(64);
    for (const met of ALL_64) {
      const others = metCount(met, ["linked", "active", "waitlist", "members", "ownAi"]);
      expect(gateOnePasses(met, AS_WRITTEN), JSON.stringify(met)).toEqual({
        passes: met.approved && others >= 3,
        others: ["linked", "active", "waitlist", "members", "ownAi"],
        othersMet: others,
      });
    }
  });

  it("never passes with #2 missed, whatever the others", () => {
    const allOthers = { linked: true, active: true, waitlist: true, members: true, ownAi: true };
    expect(gateOnePasses({ ...allOthers, approved: false }, AS_WRITTEN).passes).toBe(false);
  });

  it("leaves #6 out of the others when the founders say it doesn't count", () => {
    const config = { ...AS_WRITTEN, ownAiCountsTowardThree: false };
    for (const met of ALL_64) {
      const others = metCount(met, ["linked", "active", "waitlist", "members"]);
      expect(gateOnePasses(met, config).passes, JSON.stringify(met)).toBe(
        met.approved && others >= 3,
      );
    }
  });

  it("needs #1 too when the founders say Gate 1 can't pass with it missed", () => {
    const config = { ...AS_WRITTEN, canPassWithLinkedMissed: false };
    for (const met of ALL_64) {
      const others = metCount(met, ["linked", "active", "waitlist", "members", "ownAi"]);
      expect(gateOnePasses(met, config).passes, JSON.stringify(met)).toBe(
        met.approved && met.linked && others >= 3,
      );
    }
  });

  it("takes how many of the others it needs from the config", () => {
    const met = {
      linked: false,
      approved: true,
      active: true,
      waitlist: true,
      members: false,
      ownAi: false,
    };
    expect(gateOnePasses(met, { ...AS_WRITTEN, othersNeeded: 2 }).passes).toBe(true);
    expect(gateOnePasses(met, { ...AS_WRITTEN, othersNeeded: 3 }).passes).toBe(false);
  });
});

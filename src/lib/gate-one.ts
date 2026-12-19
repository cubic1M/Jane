import type { GateOneConfig } from "@/config/gate-one";
import { isJaneCashFrom, JANE_CASH_FROM, type JaneCashFrom } from "@/config/jane-cash";
import { PLAID_TRIAL_ITEM_LIMIT } from "@/config/plaid-items";
import { ACTIVITY_EVENTS } from "@/config/retention";
import type { PrismaClient } from "@/generated/prisma/client";
import { isTeam } from "@/lib/beta-metrics";
import { DAY_MS, isoDay } from "@/lib/dates";
import { db as defaultClient } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { isTrialEmail, isTrialUser } from "@/lib/trial-ids";

// Gate 1's six numbers (spec step 299), as plain code over rows: the readable definition.
// computeGateOneSql (src/lib/gate-one-sql.ts) works out the same in Postgres for the page, and
// gate-one.integration.test.ts checks the two agree on one snapshot of the database. The targets,
// the days and the founders' open choices are in src/config/gate-one.ts.

const WHY = "Gate 1's numbers count across people, for the founders' admin page";

// ---- The days ----

// A "YYYY-MM-DD" day's first moment in UTC, or null when it isn't a real day ("2027-02-30"), or is
// in year 0, which Postgres can't store as a date.
export function dayStart(day: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith("0000")) return null;
  const at = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(at) || isoDay(new Date(at)) !== day) return null;
  return new Date(at);
}

// Counting runs from the start day's first moment through the last moment before the gate day; on
// the gate day the block gives the verdict. Unset until the founders set both days.
export type GateOneDays =
  | { kind: "unset" }
  | { kind: "invalid" }
  | { kind: "set"; startDay: string; gateDay: string; start: Date; gate: Date };

export function gateOneDays(config: Pick<GateOneConfig, "startDay" | "gateDay">): GateOneDays {
  const { startDay, gateDay } = config;
  if (startDay === null || gateDay === null) return { kind: "unset" };
  const start = dayStart(startDay);
  const gate = dayStart(gateDay);
  if (!start || !gate || start.getTime() >= gate.getTime()) return { kind: "invalid" };
  return { kind: "set", startDay, gateDay, start, gate };
}

// ---- The rows ----

type Json = Record<string, unknown>;

export type OwnAiAnswer = {
  id: string;
  asked: number;
  saidYes: number;
  askedOn: string;
  enteredAt: Date;
};

export type GateOneRows = {
  // analytics_events: the link and upload events, and the events that say a person was there.
  events: { userId: string; name: string; properties: Json; at: Date }[];
  // audit_log: bank links, answers and their undos, saving states, approvals and waitlist joins.
  // The audit log is what a disconnect leaves (removeOrphans deletes decisions and outcomes).
  audits: {
    id: string;
    event: string;
    actorType: string;
    actorId: string | null;
    targetType: string | null;
    targetId: string | null;
    metadata: Json;
    at: Date;
  }[];
  pageViews: { userId: string; at: Date }[];
  // A digest's first click through (digests.opened_at), not the email-open pixel.
  digestClicks: { userId: string; at: Date }[];
  waitlist: { userId: string; joinedAt: Date }[];
  // Paid memberships (membership_intents of kind paid); a Reserve isn't one.
  paid: { userId: string; at: Date }[];
  ownAi: OwnAiAnswer[];
};

export type GateOneInput = {
  // The first moment counted, and the last: now, or the moment before the gate day once it's here.
  start: Date;
  asOf: Date;
  // The last day a #6 entry may have been asked on: today (UTC), or the gate day for the verdict.
  lastAskedDay: string;
  // The last moment a #6 entry may have been saved: now, but never after the gate day ends, so an
  // entry saved after the gate day doesn't change the verdict.
  lastEnteredAt: Date;
  // Never counted, by id, besides trial ids: the team and trial addresses (gateOneLeftOut).
  leftOut: string[];
  config: GateOneConfig;
};

export type WaitlistFrom = JaneCashFrom | "unknown";

export type GateOneCounts = {
  // #1, with how they came: a Plaid link, or only a statement upload. `uploaders` is every real
  // person who uploaded a statement in the window, whether or not it counted toward #1, so uploads
  // show apart either way.
  linked: {
    people: number;
    plaid: number;
    uploadOnly: number;
    uploaders: number;
    tenthPlaidLinkAt: Date | null;
  };
  // #2 over the people 14 days past their first link; the other lines are of the same people.
  approved: {
    cohort: number;
    approved: number;
    yes: number;
    didItThemselves: number;
    practice: number;
    aiProposals: number;
  };
  active: { cohort: number; active: number; clickOnly: number };
  waitlist: { linked: number; joined: number; from: Record<WaitlistFrom, number> };
  members: { linked: number; paid: number };
  ownAi: { asked: number; saidYes: number; askedOn: string } | null;
};

// What Postgres's ->> gives for a JSON value: a string as it is, null for a missing key or a JSON
// null, and any other value as its JSON text. Only ever compared with plain words here.
export const jsonText = (value: unknown): string | null =>
  value === undefined || value === null
    ? null
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

const asJson = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};

// Answers and events a standing rule or autopilot gave.
const BY_RULE = ["rule", "auto"];
// What a person's own app use is, for #3: a digest click is counted on its own line.
const APP_EVENTS = new Set(ACTIVITY_EVENTS.filter((name) => name !== "digest_clicked"));

type Dated = { userId: string; at: Date };

// ---- The definition ----

export function computeGateOne(rows: GateOneRows, input: GateOneInput): GateOneCounts {
  const { config } = input;
  const start = input.start.getTime();
  const asOf = input.asOf.getTime();
  const upTo = (at: Date) => at.getTime() <= asOf;
  const leftOut = new Set(input.leftOut);
  const counted = (userId: string) => !isTrialUser(userId) && !leftOut.has(userId);
  const has = (list: Dated[], userId: string, from: number, to: number) =>
    list.some((x) => x.userId === userId && x.at.getTime() >= from && x.at.getTime() <= to);
  const audits = rows.audits.filter((a) => upTo(a.at));
  const events = rows.events.filter((e) => upTo(e.at));

  // #1. Plaid's trial links are used from the tenth real bank link ever (not the demo bank's), the
  // team's included, as Plaid counts them. Read from the audit log, which keeps item_linked.
  const plaidLinks = audits
    .filter(
      (a) =>
        a.event === "item_linked" &&
        jsonText(a.metadata.demo) !== "true" &&
        !isTrialUser(a.actorId),
    )
    .map((a) => a.at.getTime())
    .sort((a, b) => a - b);
  const tenth = plaidLinks[PLAID_TRIAL_ITEM_LIMIT - 1] ?? null;
  const isPlaidLink = (e: GateOneRows["events"][number]) =>
    e.name === "link_succeeded" && jsonText(e.properties.demo) !== "true";
  // A statement, not a positions file (whose format starts positions_).
  const isStatement = (e: GateOneRows["events"][number]) =>
    e.name === "upload_succeeded" &&
    !(jsonText(e.properties.format) ?? "").startsWith("positions_");
  // A person is dated by their first real link, or first statement upload once the ten are used.
  const first = new Map<string, number>();
  const byPlaid = new Set<string>();
  for (const e of events) {
    const uploadCounts = isStatement(e) && tenth !== null && e.at.getTime() >= tenth;
    if (!isPlaidLink(e) && !uploadCounts) continue;
    first.set(e.userId, Math.min(first.get(e.userId) ?? Infinity, e.at.getTime()));
    if (isPlaidLink(e)) byPlaid.add(e.userId);
  }
  const linked = [...first]
    .filter(([userId, at]) => at >= start && counted(userId))
    .map(([userId, at]) => ({ userId, at }));
  const plaid = linked.filter((p) => byPlaid.has(p.userId)).length;
  const uploaders = new Set(
    events
      .filter((e) => isStatement(e) && e.at.getTime() >= start && counted(e.userId))
      .map((e) => e.userId),
  );

  // #2. A yes to a move Jane makes: the person's own decision_made yes, not a standing rule's or
  // autopilot's, and not undone. "diy" answers and the person's own saving states to said_yes or
  // done are the did-it-themselves line. Practice sweep and AI-proposal approvals are lines of
  // their own, counted only as the config says.
  const ids = (event: string, key: string) =>
    new Set(
      audits
        .filter((a) => a.event === event)
        .map((a) => jsonText(a.metadata[key]))
        .filter((id): id is string => id !== null),
    );
  const undone = ids("decision_undone", "decision_id");
  const cancelled = ids("connector_action_cancelled", "action");
  const notIn = (set: Set<string>, id: string | null) => id === null || !set.has(id);
  const answers = audits.filter(
    (a) =>
      a.event === "decision_made" &&
      a.actorType === "user" &&
      !BY_RULE.includes(jsonText(a.metadata.source) ?? "") &&
      notIn(undone, jsonText(a.metadata.decision_id)),
  );
  const answered = (choice: string): Dated[] =>
    answers.flatMap((a) =>
      a.actorId !== null && jsonText(a.metadata.choice) === choice
        ? [{ userId: a.actorId, at: a.at }]
        : [],
    );
  const yeses = answered("yes");
  const didItThemselves = [
    ...answered("diy"),
    ...audits.flatMap((a) =>
      a.event === "saving_state_changed" &&
      a.actorType === "user" &&
      a.actorId !== null &&
      ["said_yes", "done"].includes(jsonText(a.metadata.to) ?? "")
        ? [{ userId: a.actorId, at: a.at }]
        : [],
    ),
  ];
  const approvals = audits.filter(
    (a) =>
      a.event === "connector_action_approved" &&
      a.targetType === "user" &&
      a.targetId !== null &&
      notIn(cancelled, jsonText(a.metadata.action)),
  );
  // The moves whose plan says what they are: step 309 records who proposed a move when it's
  // planned (an AI's grant_id on connector_action_planned), not on the approval.
  const planned = (says: (metadata: Json) => boolean) =>
    new Set(
      audits
        .filter((a) => a.event === "connector_action_planned" && says(a.metadata))
        .map((a) => jsonText(a.metadata.action))
        .filter((id): id is string => id !== null),
    );
  const plannedPractice = planned((m) => jsonText(m.practice) === "true");
  const plannedByAi = planned((m) => (jsonText(m.grant_id) ?? "") !== "");
  const inPlan = (set: Set<string>, a: (typeof approvals)[number]) => {
    const action = jsonText(a.metadata.action);
    return action !== null && set.has(action);
  };
  // A practice sweep move (step 300), marked on its approval or its plan.
  const isPractice = (a: (typeof approvals)[number]) =>
    jsonText(a.metadata.practice) === "true" || inPlan(plannedPractice, a);
  const practice: Dated[] = approvals
    .filter(isPractice)
    .map((a) => ({ userId: a.targetId!, at: a.at }));
  // An AI's proposal, planned through its grant, that the person approved themselves.
  const aiProposals: Dated[] = approvals
    .filter(
      (a) =>
        !isPractice(a) &&
        inPlan(plannedByAi, a) &&
        a.actorType === "user" &&
        a.actorId === a.targetId,
    )
    .map((a) => ({ userId: a.targetId!, at: a.at }));
  const approveDays = config.approveWithinDays * DAY_MS;
  const approved = {
    cohort: 0,
    approved: 0,
    yes: 0,
    didItThemselves: 0,
    practice: 0,
    aiProposals: 0,
  };
  for (const p of linked.filter((p) => p.at + approveDays <= asOf)) {
    const within = (list: Dated[]) => has(list, p.userId, p.at, p.at + approveDays);
    const flags = {
      yes: within(yeses),
      didItThemselves: within(didItThemselves),
      practice: within(practice),
      aiProposals: within(aiProposals),
    };
    approved.cohort++;
    if (flags.yes) approved.yes++;
    if (flags.didItThemselves) approved.didItThemselves++;
    if (flags.practice) approved.practice++;
    if (flags.aiProposals) approved.aiProposals++;
    if (
      flags.yes ||
      (config.practiceSweepYesesCount && flags.practice) ||
      (config.aiProposalApprovalsCount && flags.aiProposals)
    ) {
      approved.approved++;
    }
  }

  // #3. Opened the app (a page view, or one of their own events) or clicked through a digest, on
  // days 23 to 30 after the first link. Emails sent, the open pixel, a rule's or autopilot's
  // answers and what a person's AI does through a grant aren't the person.
  const own = (e: GateOneRows["events"][number]) =>
    !BY_RULE.includes(jsonText(e.properties.source) ?? "") &&
    (jsonText(e.properties.grant_id) ?? "") === "";
  const app: Dated[] = [
    ...rows.pageViews,
    ...events.filter((e) => APP_EVENTS.has(e.name) && own(e)),
  ];
  const clicks: Dated[] = [
    ...rows.digestClicks,
    ...events.filter((e) => e.name === "digest_clicked" && own(e)),
  ];
  const activeFrom = config.activeFromDay * DAY_MS;
  const activeTo = config.activeToDay * DAY_MS;
  const active = { cohort: 0, active: 0, clickOnly: 0 };
  for (const p of linked.filter((p) => p.at + activeTo <= asOf)) {
    const opened = has(app, p.userId, p.at + activeFrom, p.at + activeTo);
    const clicked = has(clicks, p.userId, p.at + activeFrom, p.at + activeTo);
    active.cohort++;
    if (opened || clicked) active.active++;
    if (clicked && !opened) active.clickOnly++;
  }

  // #4, with where each joined: the place on their first join's audit row, if it has one.
  const joined = new Set(rows.waitlist.filter((w) => upTo(w.joinedAt)).map((w) => w.userId));
  const firstJoin = new Map<string, string | null>();
  for (const a of audits
    .filter((a) => a.event === "jane_cash_waitlist_joined" && a.actorType === "user")
    .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (a.actorId !== null && !firstJoin.has(a.actorId)) {
      firstJoin.set(a.actorId, jsonText(a.metadata.from));
    }
  }
  const from = Object.fromEntries([...JANE_CASH_FROM, "unknown"].map((k) => [k, 0])) as Record<
    WaitlistFrom,
    number
  >;
  for (const p of linked.filter((p) => joined.has(p.userId))) {
    const place = firstJoin.get(p.userId) ?? null;
    from[isJaneCashFrom(place) ? place : "unknown"]++;
  }

  // #5. Paid memberships; test-mode payments are never recorded (src/app/api/stripe/webhook).
  const paid = new Set(rows.paid.filter((m) => upTo(m.at)).map((m) => m.userId));

  // #6. The founders' latest entry, asked by the last day that counts and saved by the last moment.
  const entry =
    rows.ownAi
      .filter(
        (e) =>
          e.askedOn <= input.lastAskedDay && e.enteredAt.getTime() <= input.lastEnteredAt.getTime(),
      )
      .sort(
        (a, b) =>
          b.enteredAt.getTime() - a.enteredAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )[0] ?? null;

  return {
    linked: {
      people: linked.length,
      plaid,
      uploadOnly: linked.length - plaid,
      uploaders: uploaders.size,
      tenthPlaidLinkAt: tenth === null ? null : new Date(tenth),
    },
    approved,
    active,
    waitlist: {
      linked: linked.length,
      joined: linked.filter((p) => joined.has(p.userId)).length,
      from,
    },
    members: { linked: linked.length, paid: linked.filter((p) => paid.has(p.userId)).length },
    ownAi: entry && { asked: entry.asked, saidYes: entry.saidYes, askedOn: entry.askedOn },
  };
}

// ---- Met, and the pass rule ----

export const GATE_ONE_NUMBERS = [
  "linked",
  "approved",
  "active",
  "waitlist",
  "members",
  "ownAi",
] as const;
export type GateOneNumber = (typeof GATE_ONE_NUMBERS)[number];
export type GateOneMet = Record<GateOneNumber, boolean>;

// A share is met at its target or above, worked out in whole numbers; with nobody to count yet it
// isn't met.
export const shareMet = (part: number, whole: number, percent: number): boolean =>
  whole > 0 && part * 100 >= percent * whole;

export function gateOneMet(counts: GateOneCounts, config: GateOneConfig): GateOneMet {
  const target = config.shareTargets;
  return {
    linked: counts.linked.people >= config.linkedTarget,
    approved: shareMet(counts.approved.approved, counts.approved.cohort, target.approved),
    active: shareMet(counts.active.active, counts.active.cohort, target.active),
    waitlist: shareMet(counts.waitlist.joined, counts.waitlist.linked, target.waitlist),
    members: shareMet(counts.members.paid, counts.members.linked, target.members),
    ownAi:
      counts.ownAi !== null && shareMet(counts.ownAi.saidYes, counts.ownAi.asked, target.ownAi),
  };
}

export type GateOnePass = {
  passes: boolean;
  // The numbers besides #2 the rule counts, and how many of them are met.
  others: GateOneNumber[];
  othersMet: number;
};

// The founders' pass rule (2026-12-18): #2 met and at least three of the other five. With #2 missed
// the product is fixed before a partner is signed, whatever the others say.
export function gateOnePasses(
  met: GateOneMet,
  config: Pick<
    GateOneConfig,
    "othersNeeded" | "ownAiCountsTowardThree" | "canPassWithLinkedMissed"
  >,
): GateOnePass {
  const others = GATE_ONE_NUMBERS.filter(
    (n) => n !== "approved" && (n !== "ownAi" || config.ownAiCountsTowardThree),
  );
  const othersMet = others.filter((n) => met[n]).length;
  const passes =
    met.approved &&
    (config.canPassWithLinkedMissed || met.linked) &&
    othersMet >= config.othersNeeded;
  return { passes, others, othersMet };
}

// ---- Reading the rows ----

const AUDIT_EVENTS = [
  "item_linked",
  "decision_made",
  "decision_undone",
  "saving_state_changed",
  "connector_action_planned",
  "connector_action_approved",
  "connector_action_cancelled",
  "jane_cash_waitlist_joined",
];
const EVENT_NAMES = [...new Set(["link_succeeded", "upload_succeeded", ...ACTIVITY_EVENTS])];

// Every row the definition reads, by kind; computeGateOne picks the days and the people.
export async function loadGateOneRows({
  client = defaultClient,
}: { client?: PrismaClient } = {}): Promise<GateOneRows> {
  const system = systemDb(WHY, client);
  const [events, audits, pageViews, digests, waitlist, paid, ownAi] = await Promise.all([
    system.analyticsEvent.findMany({
      where: { name: { in: EVENT_NAMES }, userId: { not: null } },
      select: { userId: true, name: true, properties: true, createdAt: true },
    }),
    system.auditLog.findMany({
      where: { event: { in: AUDIT_EVENTS } },
      select: {
        id: true,
        event: true,
        actorType: true,
        actorId: true,
        targetType: true,
        targetId: true,
        metadata: true,
        createdAt: true,
      },
    }),
    system.activityEvent.findMany({
      where: { kind: "page_view", userId: { not: null } },
      select: { userId: true, createdAt: true },
    }),
    system.digest.findMany({
      where: { openedAt: { not: null } },
      select: { userId: true, openedAt: true },
    }),
    system.janeCashWaitlistEntry.findMany({ select: { userId: true, joinedAt: true } }),
    system.membershipIntent.findMany({
      where: { kind: "paid" },
      select: { userId: true, createdAt: true },
    }),
    system.gateOneAiAnswer.findMany({
      select: { id: true, asked: true, saidYes: true, askedOn: true, enteredAt: true },
    }),
  ]);
  return {
    events: events.flatMap((e) =>
      e.userId
        ? [{ userId: e.userId, name: e.name, properties: asJson(e.properties), at: e.createdAt }]
        : [],
    ),
    audits: audits.map((a) => ({
      id: a.id,
      event: a.event,
      actorType: a.actorType,
      actorId: a.actorId,
      targetType: a.targetType,
      targetId: a.targetId,
      metadata: asJson(a.metadata),
      at: a.createdAt,
    })),
    pageViews: pageViews.flatMap((v) => (v.userId ? [{ userId: v.userId, at: v.createdAt }] : [])),
    digestClicks: digests.flatMap((d) =>
      d.openedAt ? [{ userId: d.userId, at: d.openedAt }] : [],
    ),
    waitlist,
    paid: paid.map((m) => ({ userId: m.userId, at: m.createdAt })),
    ownAi: ownAi.map((e) => ({ ...e, askedOn: isoDay(e.askedOn) })),
  };
}

// Who Gate 1 never counts, by id, besides trial ids: the team (an admin, ADMIN_EMAILS or
// FOUNDER_EMAILS) and anyone at a trial address.
export async function gateOneLeftOut({
  client = defaultClient,
}: { client?: PrismaClient } = {}): Promise<string[]> {
  const users = await systemDb(WHY, client).user.findMany({
    select: { id: true, email: true, role: true },
  });
  return users
    .filter((u) => !isTrialUser(u.id) && (isTrialEmail(u.email) || isTeam(u.email, u.role)))
    .map((u) => u.id);
}

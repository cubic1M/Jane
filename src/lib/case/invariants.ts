import { AGENT_MAX_FOLLOW_UPS } from "@/config/agent";
import { CASE_JOB_OVERDUE_MINUTES, CASE_REPLAY_DAYS } from "@/config/case";
import { TICK_JOB_KINDS } from "@/config/jobs";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { isChoiceEvent, TRIMMED, type ChoiceEventType, type Option } from "./decisions";
import type { CaseEventOf, CaseState } from "./events";
import { eventOf, replay, type LoggedEvent } from "./replay";

// Two things that must hold of every case, read across people. Action ids and counts only: nothing
// of a person, a company or a message leaves here.
//
// One writer at a time: an action's log replays to exactly what its row says. A change made beside
// the log, or two writers crossing, shows as a difference.
//
// Nothing waits for nothing: an open case the agent has to move has exactly one thing that will wake
// it. A case waiting on the person (their answer, their cancellation) waits on them, and a switch
// being watched is read every day; neither needs a time of its own.

const WHY = "Case checks: read every open case's state and log, ids only";

const TRIAL = `${TRIAL_ID_PREFIX.replace("_", "\\_")}%`;
const DAY_MS = 24 * 60 * 60 * 1000;
// The jobs that move a case. The support lookup doesn't: it finds an address for the team.
const MOVES = TICK_JOB_KINDS.filter((kind) => kind !== "find_support_contact");
// The simulated company's answer stands in for a reply: it wakes a case that has nothing of Jane's
// own set (a phone call), and is no second wake-up beside Jane's own timer.
const STANDS_IN: readonly string[] = ["agent_simulated_reply", "voice_simulated_result"];

export type WakingJob = { kind: string; wakeAt: string | null; revision: number | null };

export type Waiting = {
  id: string;
  agent: string;
  nextAt: Date | null;
  confirmAfter: Date | null;
  revision: number;
  jobs: WakingJob[];
};

// How many things will wake this case. Only what will move it counts: a timer set for a moment or a
// revision the case has left does nothing when it fires, and nor does a leftover first step once the
// case waits for a reply.
export function wakeUps(waiting: Waiting, now: Date): number {
  const nextAt = waiting.nextAt?.toISOString() ?? null;
  // An email or a reading under way is what moves the case next; the timer behind it is for after.
  const underWay = waiting.jobs.filter(
    (job) => job.kind === "agent_send" || job.kind === "agent_reply",
  ).length;
  if (underWay > 0) return underWay;
  const timers = waiting.jobs.filter((job) => {
    if (job.kind !== "agent_step") return false;
    if (job.wakeAt === null) return waiting.agent === "working";
    return job.wakeAt === nextAt && (job.revision ?? 0) === waiting.revision;
  }).length;
  if (timers > 0) return timers;
  // The daily follow-up run reads a wait for a reply by its moment, and the daily watch a
  // cancellation by its date. Nothing reads a moment on a case being worked.
  if (waiting.agent === "waiting_reply" && waiting.nextAt && waiting.nextAt > now) return 1;
  if (waiting.agent === "confirming" && waiting.confirmAfter) return 1;
  return waiting.jobs.some((job) => STANDS_IN.includes(job.kind)) ? 1 : 0;
}

export type CaseChecks = {
  // Open cases the agent has to move.
  waiting: number;
  // Ids, in order. The first two must be empty.
  offLog: string[];
  withoutWakeUp: string[];
  // More than one thing will wake it: harmless while every send is once, worth a look.
  manyWakeUps: string[];
  // Jobs of the agent's long past due: nothing is running the queue.
  overdueJobs: number;
};

const people = (column: string, only?: string) =>
  only === undefined
    ? Prisma.sql`${Prisma.raw(column)} NOT LIKE ${TRIAL}`
    : Prisma.sql`${Prisma.raw(column)} = ${only}`;

export async function caseChecks({
  client = defaultClient,
  now = new Date(),
  only,
}: { client?: PrismaClient; now?: Date; only?: string } = {}): Promise<CaseChecks> {
  const db = systemDb(WHY, client);
  const kinds = Prisma.join(MOVES.map((kind) => Prisma.sql`${kind}`));
  // Each of these is one statement, so a case and its jobs, or its log, are read as of one moment.
  const [open, logs, overdue] = await Promise.all([
    db.$queryRaw<Waiting[]>(Prisma.sql`
      SELECT a.id, a.agent_state::text AS agent, a.agent_next_at AS "nextAt",
        a.confirm_after AS "confirmAfter", a.revision,
        coalesce((
          SELECT json_agg(json_build_object('kind', j.kind, 'wakeAt', j.payload->>'wakeAt',
            'revision', (j.payload->>'revision')::int))
          FROM jobs j
          WHERE j.status IN ('queued', 'running') AND j.kind IN (${kinds})
            AND j.payload->>'actionId' = a.id
        ), '[]') AS jobs
      FROM actions a
      WHERE a.status::text IN ('queued', 'in_progress')
        AND a.agent_state::text IN ('working', 'waiting_reply', 'confirming')
        AND ${people("a.user_id", only)}
      ORDER BY a.id`),
    db.$queryRaw<{ id: string; status: string; agent: string | null; log: Row[] }[]>(Prisma.sql`
      SELECT a.id, a.status::text AS status, a.agent_state::text AS agent,
        json_agg(json_build_object('seq', e.seq, 'type', e.type, 'channel', e.channel,
          'payload', e.payload, 'createdAt', e.created_at) ORDER BY e.seq) AS log
      FROM actions a JOIN case_events e ON e.action_id = a.id
      WHERE ${people("a.user_id", only)}
        AND (a.status::text IN ('queued', 'in_progress', 'waiting_on_user')
          OR a.updated_at > ${new Date(now.getTime() - CASE_REPLAY_DAYS * DAY_MS)})
      GROUP BY a.id
      ORDER BY a.id`),
    db.job.count({
      where: {
        status: "queued",
        kind: { in: [...TICK_JOB_KINDS] },
        runAt: { lt: new Date(now.getTime() - CASE_JOB_OVERDUE_MINUTES * 60_000) },
        ...(only === undefined ? {} : { payload: { path: ["userId"], equals: only } }),
      },
    }),
  ]);
  const counted = open.map((row) => ({ id: row.id, n: wakeUps(row, now) }));
  return {
    waiting: open.length,
    offLog: logs.filter((row) => !addsUp(row.log, row)).map((row) => row.id),
    withoutWakeUp: counted.filter((c) => c.n === 0).map((c) => c.id),
    manyWakeUps: counted.filter((c) => c.n > 1).map((c) => c.id),
    overdueJobs: overdue,
  };
}

type Row = Omit<LoggedEvent, "createdAt"> & { createdAt: string };

// --- The decision record ---
//
// Every event that is a choice has exactly one record, and what the record says was chosen is what
// the event says happened. A record chooses one of its open options. A case's records are numbered
// 1, 2, 3. And none had to be trimmed: something the engine put in a record that a record may not
// hold is a fault to fix, even though the case went on.
//
// Cases are older than their records, so the first rule holds for the events from the moment the
// first record was ever written: before that, none were being kept. A case none of whose records
// were kept, or whose first choice has none, is caught from then on.

export type RecordedDecision = {
  seq: number;
  point: string;
  options: unknown;
  chosen: string;
  why: unknown;
  facts: unknown;
  eventSeq: number | null;
};

type Agrees<T extends ChoiceEventType> = (event: CaseEventOf<T>, d: RecordedDecision) => boolean;

const is = (d: RecordedDecision, point: string, chosen: string) =>
  d.point === point && d.chosen === chosen;
const firstReason = (d: RecordedDecision) => (Array.isArray(d.why) ? d.why[0] : undefined);

// For each event that is a choice, what its record must say. A new one doesn't compile until it is
// here.
const AGREES: { [T in ChoiceEventType]: Agrees<T> } = {
  started: (e, d) => is(d, "take_on", e.holdUntil ? "hold" : "start_now"),
  request_due: (_, d) => is(d, "next_step", "email"),
  request_sent: (e, d) =>
    e.channel === "voice" ? is(d, "next_step", "call") : is(d, "message_check", "send"),
  // What the event implies is the table's: the follow-ups are spent at the limit. The record must
  // say that limit, and how many had been sent, not just agree with itself.
  follow_up_due: (e, d) => {
    const facts = (d.facts ?? {}) as { limit?: unknown; sentSoFar?: unknown };
    return (
      is(d, "timer", e.sentSoFar >= AGENT_MAX_FOLLOW_UPS ? "team" : "follow_up") &&
      facts.limit === AGENT_MAX_FOLLOW_UPS &&
      facts.sentSoFar === e.sentSoFar
    );
  },
  send_started: (_, d) => is(d, "send_mark", "send"),
  // The hand-off's own code is the first of its reasons.
  handed_off: (e, d) =>
    (d.chosen === "team" || d.chosen === "ask_a_person") && firstReason(d) === e.why,
  self_cancel_asked: (_, d) => is(d, "next_step", "own_cancel"),
  cancel_confirmed: (_, d) => is(d, "cancel_watch", "confirmed"),
  cancel_charged: (_, d) => is(d, "cancel_watch", "charged_after_cancel"),
  cancel_reminded: (_, d) => is(d, "cancel_watch", "remind"),
  switch_asked: (_, d) => is(d, "next_step", "switch"),
  switch_bound: (_, d) => is(d, "next_step", "insurance_switch"),
  switch_confirmed: (_, d) => is(d, "switch_watch", "switched"),
  reply_kept: (e, d) => is(d, "incoming", "keep") && firstReason(d) === e.why,
  reply_taken: (_, d) => is(d, "incoming", "take"),
  reply_read: (e, d) =>
    is(d, "reading", e.outcome === "needs_info" ? (e.next ?? "ask") : e.outcome),
  answer_given: (_, d) => is(d, "owner_answer", "answer"),
  call_read: (e, d) => is(d, "call_reading", e.result),
  offer_answered: (e, d) => is(d, "owner_offer", e.accepted ? "accept" : "decline"),
  offer_read: (e, d) => is(d, "offer", e.next),
  offer_decided: (e, d) => is(d, "owner_offer", e.accepted ? "accept" : "decline"),
  bill_checked: (e, d) => is(d, "bill_check", e.result),
  refund_seen: (e, d) => is(d, "refund_check", e.closed ? "count_and_close" : "count"),
  saving_checked: (e, d) => is(d, "saving_check", e.to),
  team_changed: (e, d) => is(d, "team_status", e.to),
};

export type DecisionFaults = {
  // A choice with no record or two, a record that says something else happened, or a record
  // pointing at an event that isn't a choice.
  unrecorded: boolean;
  choseRuledOut: boolean;
  numberGaps: boolean;
  trimmed: boolean;
};

// What is wrong with one case's records, against its log. `since`: records were being kept from
// then (null: none ever were, so none are asked for).
export function decisionFaults(
  log: readonly LoggedEvent[],
  decisions: readonly RecordedDecision[],
  since: Date | null,
): DecisionFaults {
  const inOrder = [...decisions].sort((a, b) => a.seq - b.seq);
  const linked = inOrder.filter((d) => d.eventSeq !== null);
  const choices = new Map(log.filter((e) => isChoiceEvent(e.type)).map((e) => [e.seq, e]));
  const matched = (event: LoggedEvent) => {
    const records = linked.filter((d) => d.eventSeq === event.seq);
    if (records.length !== 1) return false;
    const happened = eventOf(event);
    return (AGREES[happened.type as ChoiceEventType] as Agrees<ChoiceEventType>)(
      happened as CaseEventOf<ChoiceEventType>,
      records[0]!,
    );
  };
  return {
    unrecorded:
      linked.some((d) => !choices.has(d.eventSeq!)) ||
      [...choices.values()].some((e) => since !== null && e.createdAt >= since && !matched(e)),
    choseRuledOut: inOrder.some(
      (d) => !((d.options ?? []) as Option[]).some((o) => o.code === d.chosen && o.open),
    ),
    numberGaps: inOrder.some((d, i) => d.seq !== i + 1),
    trimmed: inOrder.some((d) => Array.isArray(d.why) && d.why.includes(TRIMMED)),
  };
}

// The ids of the cases where each doesn't hold.
export type DecisionChecks = Record<keyof DecisionFaults, string[]>;

export async function decisionChecks({
  client = defaultClient,
  now = new Date(),
  only,
}: { client?: PrismaClient; now?: Date; only?: string } = {}): Promise<DecisionChecks> {
  // One statement, so a case's log and its records are read as of one moment.
  const cases = await systemDb(WHY, client).$queryRaw<
    { id: string; since: string | null; log: Row[] | null; decisions: RecordedDecision[] | null }[]
  >(Prisma.sql`
    SELECT a.id,
      (SELECT min(created_at) FROM case_decisions) AS since,
      (SELECT json_agg(json_build_object('seq', e.seq, 'type', e.type, 'channel', e.channel,
        'payload', e.payload, 'createdAt', e.created_at) ORDER BY e.seq)
       FROM case_events e WHERE e.action_id = a.id) AS log,
      (SELECT json_agg(json_build_object('seq', d.seq, 'point', d.point, 'options', d.options,
        'chosen', d.chosen, 'why', d.why, 'facts', d.facts, 'eventSeq', d.event_seq) ORDER BY d.seq)
       FROM case_decisions d WHERE d.action_id = a.id) AS decisions
    FROM actions a
    WHERE ${people("a.user_id", only)}
      AND (EXISTS (SELECT 1 FROM case_decisions d WHERE d.action_id = a.id)
        OR EXISTS (SELECT 1 FROM case_events e WHERE e.action_id = a.id
          AND e.created_at >= (SELECT min(created_at) FROM case_decisions)))
      AND (a.status::text IN ('queued', 'in_progress', 'waiting_on_user')
        OR a.updated_at > ${new Date(now.getTime() - CASE_REPLAY_DAYS * DAY_MS)})
    ORDER BY a.id`);
  const found: DecisionChecks = {
    unrecorded: [],
    choseRuledOut: [],
    numberGaps: [],
    trimmed: [],
  };
  for (const { id, since, log, decisions } of cases) {
    const events = (log ?? []).map((e) => ({ ...e, createdAt: new Date(e.createdAt) }));
    let faults: DecisionFaults;
    try {
      faults = decisionFaults(events, decisions ?? [], since ? new Date(since) : null);
    } catch {
      // An event this code doesn't know can't be checked.
      faults = { unrecorded: true, choseRuledOut: false, numberGaps: false, trimmed: false };
    }
    for (const key of Object.keys(found) as (keyof DecisionFaults)[]) {
      if (faults[key]) found[key].push(id);
    }
  }
  return found;
}

function addsUp(log: Row[], row: { status: string; agent: string | null }): boolean {
  try {
    const { state, refused } = replay(log.map((e) => ({ ...e, createdAt: new Date(e.createdAt) })));
    const now: CaseState = state;
    return (
      refused.length === 0 &&
      log.every((e, i) => e.seq === i + 1) &&
      now.status === row.status &&
      now.agent === row.agent
    );
  } catch {
    // An event this code doesn't know can't be checked, which is a difference too.
    return false;
  }
}

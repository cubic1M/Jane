import { CASE_JOB_OVERDUE_MINUTES, CASE_REPLAY_DAYS } from "@/config/case";
import { TICK_JOB_KINDS } from "@/config/jobs";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import type { CaseState } from "./events";
import { replay, type LoggedEvent } from "./replay";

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

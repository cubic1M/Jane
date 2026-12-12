import { TICK_JOB_KINDS } from "@/config/jobs";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import type { ActionStatus, AgentState, PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { logQueueView, type Admin } from "@/lib/concierge";
import { isPracticeUser } from "@/lib/practice/ids";
import { systemDb } from "@/lib/system-db";
import {
  effectWords,
  REASONS,
  shownDecision,
  stateWords,
  type ShownDecision,
} from "./decision-words";
import { isChoiceEvent } from "./decisions";
import { explainCase, type Step } from "./explain";
import { wakeUps, type WakingJob } from "./invariants";
import { eventOf } from "./replay";
import { eventWords } from "./words";

// What the team sees of the agent's cases, read-only: one action's timeline, and what is open
// with what happens next. Both are admin pages' (the Admin comes from requireAdmin), across people,
// and the page's view is on the access log (src/lib/concierge.ts).

const WHY = "Admin page: the agent's cases across people, behind ADMIN_EMAILS and two-factor";

export const CHANNEL_WORDS: Record<string, string> = {
  email: "Email",
  voice: "Phone",
  post: "Post",
  owner: "The person",
};

export type TimelineEntry = {
  // The event's number; null for a choice that no event came of.
  seq: number | null;
  at: Date;
  words: string;
  channel: string | null;
  step: number | null;
  messageId: string | null;
  // What the rule table made of the event. Worked out from the log, so every case has it.
  rule: { before: string; after: string; setOff: string[]; reason: string } | null;
  decision: ShownDecision | null;
  // A choice from before records were kept.
  noRecord: boolean;
  // A record is there but can't be read as one (written by something this version doesn't know).
  unshown: boolean;
};

// A record that can't be shown is one line on its row; it never takes the page down with it.
function showing(row: Parameters<typeof shownDecision>[0]) {
  try {
    return { decision: shownDecision(row), unshown: false };
  } catch {
    return { decision: null, unshown: true };
  }
}

export type TimelineStep = {
  position: number;
  channel: string;
  status: string;
  result: string | null;
};

type Row = Parameters<typeof eventOf>[0];

function wordsOf(row: Row): string {
  try {
    return eventWords(eventOf(row));
  } catch {
    // Written by newer code than this: named, rather than breaking the page.
    return `Something this version has no words for (${row.type})`;
  }
}

const ruleOf = (step: Step, practice: boolean): TimelineEntry["rule"] => ({
  before: stateWords(step.before, { practice }),
  after: stateWords(step.after, { practice }),
  setOff: step.effects.map(effectWords),
  reason: step.reason ? REASONS[step.reason] : "This version doesn't know this event",
});

// One action's case: every event in order, each with what the rules made of it and the decision
// behind it, and between them the choices no event came of. The page's view is logged by the page
// (getActionForAdmin, src/lib/concierge.ts).
export async function caseTimeline(
  _admin: Admin,
  actionId: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<{ entries: TimelineEntry[]; steps: TimelineStep[] }> {
  const db = systemDb(WHY, client);
  const [events, steps, decisions] = await Promise.all([
    db.caseEvent.findMany({
      where: { actionId },
      orderBy: { seq: "asc" },
      select: {
        seq: true,
        type: true,
        channel: true,
        payload: true,
        createdAt: true,
        stepId: true,
      },
    }),
    db.caseStep.findMany({
      where: { actionId },
      orderBy: { position: "asc" },
      select: { id: true, position: true, channel: true, status: true, result: true },
    }),
    db.caseDecision.findMany({
      where: { actionId },
      orderBy: { seq: "asc" },
      select: {
        point: true,
        options: true,
        chosen: true,
        why: true,
        decidedBy: true,
        facts: true,
        ai: true,
        eventSeq: true,
        seq: true,
        createdAt: true,
      },
    }),
  ]);
  const position = new Map(steps.map((s) => [s.id, s.position]));
  // A practice case has no team: the words say the owner has it, and what next month's bill is for.
  const owner = await db.action.findUnique({ where: { id: actionId }, select: { userId: true } });
  const practice = isPracticeUser(owner?.userId);
  const explained = new Map(explainCase(events).map((s) => [s.seq, s]));
  const behind = new Map(decisions.map((d) => [d.eventSeq, d]));
  const entries: TimelineEntry[] = events.map((row) => {
    const messageId = (row.payload as { messageId?: unknown } | null)?.messageId;
    const decision = behind.get(row.seq);
    return {
      seq: row.seq,
      at: row.createdAt,
      words: wordsOf(row),
      channel: row.channel,
      step: row.stepId ? (position.get(row.stepId) ?? null) : null,
      messageId: typeof messageId === "string" ? messageId : null,
      rule: ruleOf(explained.get(row.seq)!, practice),
      ...(decision ? showing(decision) : { decision: null, unshown: false }),
      noRecord: !decision && isChoiceEvent(row.type),
    };
  });
  // A choice no event came of goes where it was made: after the event of the record before it,
  // in the records' own order (so two clocks can't misplace it).
  for (const decision of decisions.filter((d) => d.eventSeq === null)) {
    const { decision: shown, unshown } = showing(decision);
    const before = decisions.filter((d) => d.seq < decision.seq && d.eventSeq !== null).at(-1);
    let at = before ? entries.findIndex((e) => e.seq === before.eventSeq) + 1 : 0;
    // After any of these already put there.
    while (entries[at] && entries[at]!.seq === null) at += 1;
    entries.splice(at, 0, {
      seq: null,
      at: decision.createdAt,
      words: shown
        ? `Decided: ${shown.chosen.charAt(0).toLowerCase()}${shown.chosen.slice(1)}`
        : "A decision was made",
      channel: null,
      step: null,
      messageId: null,
      rule: null,
      decision: shown,
      noRecord: false,
      unshown,
    });
  }
  return {
    entries,
    steps: steps.map(({ position, channel, status, result }) => ({
      position,
      channel,
      status,
      result,
    })),
  };
}

export type NextWake = { words: string; at: Date | null; missing: boolean };

type OpenCase = {
  status: ActionStatus;
  agent: AgentState;
  nextAt: Date | null;
  confirmAfter: Date | null;
  revision: number;
  jobs: (WakingJob & { runAt: Date })[];
};

// What happens next to an open case, in words, with the moment where there is one; `missing` when
// the agent has to move it and nothing will (src/lib/case/invariants.ts).
export function nextWake(open: OpenCase, now: Date): NextWake {
  const say = (words: string, at: Date | null = null) => ({ words, at, missing: false });
  if (open.status === "waiting_on_user") return say("Waiting on the person");
  if (open.agent === "switching") return say("Daily watch of the account");
  const countable = ["working", "waiting_reply", "confirming"].includes(open.agent);
  if (countable && wakeUps({ ...open, id: "" }, now) === 0) {
    return { words: "No wake-up set", at: null, missing: true };
  }
  const job = (kind: string) => open.jobs.find((j) => j.kind === kind);
  const send = job("agent_send");
  if (send) return say("An email is going out", send.runAt);
  const reading = job("agent_reply");
  if (reading) return say("A reply is being read", reading.runAt);
  const nextAt = open.nextAt?.toISOString() ?? null;
  const step = open.jobs
    .filter(
      (j) =>
        j.kind === "agent_step" &&
        (j.wakeAt === null
          ? open.agent === "working"
          : j.wakeAt === nextAt && (j.revision ?? 0) === open.revision),
    )
    .sort((a, b) => a.runAt.getTime() - b.runAt.getTime())[0];
  if (step) {
    return say(open.agent === "waiting_reply" ? "Follow-up timer" : "The agent's step", step.runAt);
  }
  if (open.agent === "confirming") return say("Daily watch for the next charge", open.confirmAfter);
  if (open.agent === "waiting_reply" && open.nextAt && open.nextAt > now) {
    return say("The daily follow-up run, from", open.nextAt);
  }
  return say("The simulated company's answer");
}

export type AgentCase = {
  id: string;
  title: string;
  email: string | null;
  status: ActionStatus;
  agent: AgentState;
  last: { words: string; at: Date } | null;
  next: NextWake;
};

// Every open case the agent is working, with its last event and what happens next.
export async function agentCases(
  admin: Admin,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<AgentCase[]> {
  const db = systemDb(WHY, client);
  const actions = await db.action.findMany({
    where: {
      userId: { not: { startsWith: TRIAL_ID_PREFIX } },
      status: { in: ["queued", "in_progress", "waiting_on_user"] },
      agentState: { in: ["working", "waiting_reply", "confirming", "switching"] },
    },
    select: {
      id: true,
      userId: true,
      status: true,
      agentState: true,
      agentNextAt: true,
      confirmAfter: true,
      revision: true,
      user: { select: { email: true } },
      decision: { select: { cardSnapshot: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  // One whose person was deleted mid-request comes back without its decision.
  const shown = actions.filter((a) => a.decision);
  if (shown.length === 0) return [];
  const ids = shown.map((a) => a.id);
  const [latest, jobs] = await Promise.all([
    db.caseEvent.findMany({
      where: { actionId: { in: ids } },
      orderBy: [{ actionId: "asc" }, { seq: "desc" }],
      distinct: ["actionId"],
      select: {
        actionId: true,
        seq: true,
        type: true,
        channel: true,
        payload: true,
        createdAt: true,
      },
    }),
    db.job.findMany({
      where: {
        status: { in: ["queued", "running"] },
        kind: { in: [...TICK_JOB_KINDS] },
        OR: ids.map((id) => ({ payload: { path: ["actionId"], equals: id } })),
      },
      select: { kind: true, payload: true, runAt: true },
    }),
  ]);
  await logQueueView(admin, { type: null, status: null, assignee: null }, shown, client);
  const lastOf = new Map(latest.map((e) => [e.actionId, e]));
  return shown.map((a) => {
    const event = lastOf.get(a.id);
    const theirs = jobs.flatMap((j) => {
      const p = j.payload as { actionId?: string; wakeAt?: string; revision?: number };
      return p.actionId === a.id && j.kind !== "find_support_contact"
        ? [{ kind: j.kind, wakeAt: p.wakeAt ?? null, revision: p.revision ?? null, runAt: j.runAt }]
        : [];
    });
    const agent = a.agentState!;
    const title = (a.decision.cardSnapshot as { title?: unknown } | null)?.title;
    return {
      id: a.id,
      title: typeof title === "string" ? title : "Request",
      email: a.user.email,
      status: a.status,
      agent,
      last: event ? { words: wordsOf(event), at: event.createdAt } : null,
      next: nextWake(
        {
          status: a.status,
          agent,
          nextAt: a.agentNextAt,
          confirmAfter: a.confirmAfter,
          revision: a.revision,
          jobs: theirs,
        },
        now,
      ),
    };
  });
}

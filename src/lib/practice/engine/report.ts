import type { PrismaClient } from "@/generated/prisma/client";
import { eventWords } from "@/lib/case/words";
import type { CaseEvent } from "@/lib/case/events";
import { eventOf } from "@/lib/case/replay";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { monthlyPriceOf, type Snapshot } from "../bill-math";
import { allowedFigures, figuresIn, unsupportedFigures } from "../jane/messages";
import type { Offer } from "../jane/offer";
import { DESKS } from "../world/desks";
import { score, type Ending, type Score } from "../world/score";
import { loadSnapshot, practiceFactsOf, type PracticeFacts } from "./facts";
import { ownerStamp } from "../ids";
import { systemDb } from "@/lib/system-db";
import { ownedPractice } from "./owner";
import { nextJobOf } from "./clock";

// What the owner's case page shows, read from the practice person's own rows: a timeline in plain
// words, each message, the offer waiting for them, the two bills, and the score once it is over.

export type TimelineItem = {
  seq: number;
  at: Date;
  // Days since the case began, on the practice clock.
  day: number;
  words: string;
  message: { from: "jane" | "vendor"; subject: string; body: string; call: boolean } | null;
};

export type WaitingOffer = {
  monthlyCents: number;
  months: number | null;
  contractMonths: number;
  currentCents: number;
};

export type PracticeReport = {
  practiceId: string;
  actionId: string;
  vendor: { name: string; blurb: string };
  limits: PracticeFacts["limits"];
  currentCents: number;
  state: { status: string; agent: string | null };
  // Waiting on the owner's yes or no.
  waiting: WaitingOffer | null;
  // Over: nothing more will happen on its own (the owner has it, or it ended).
  over: boolean;
  canPlay: boolean;
  bills: { first: Snapshot; next: Snapshot | null };
  timeline: TimelineItem[];
  verdict: "proven" | "not_applied" | null;
  // The months the agreed price holds, when it ends (null: it has no end).
  agreedMonths: number | null;
  score: Score | null;
};

const HOUR = 3_600_000;
const dayStart = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export async function practiceReport(
  ownerId: string,
  practiceId: unknown,
  client: PrismaClient = defaultClient,
): Promise<PracticeReport | null> {
  const id = await ownedPractice(ownerId, practiceId, client);
  if (!id) return null;
  const db = scopedFor(id, client);
  const action = await db.actions.findFirst({
    select: {
      id: true,
      status: true,
      agentState: true,
      decision: { select: { finding: { select: { evidence: true } } } },
    },
  });
  if (!action) return null;
  const facts = practiceFactsOf(action.decision.finding.evidence, action.id);
  if (!facts) return null;
  const desk = DESKS[facts.desk];
  const [rows, messages, first, bills] = await Promise.all([
    db.caseEvents.findMany({
      where: { actionId: action.id },
      orderBy: { seq: "asc" },
      select: { seq: true, type: true, channel: true, payload: true, createdAt: true },
    }),
    db.agentMessages.findMany({
      where: { actionId: action.id },
      select: { id: true, direction: true, subject: true, body: true },
    }),
    loadSnapshot(id, facts.billId, client),
    db.businessBills.findMany({
      where: { fileName: { startsWith: "practice:" } },
      select: { id: true, fileName: true },
    }),
  ]);
  const events: CaseEvent[] = rows.map((r) => eventOf(r as never));
  const byId = new Map(messages.map((m) => [m.id, m]));
  const began = rows[0]?.createdAt ?? new Date();
  // A message is shown once: with the first event that points at it.
  const shown = new Set<string>();
  const timeline: TimelineItem[] = rows.map((row, i) => {
    const messageId = (row.payload as { messageId?: unknown }).messageId;
    const m =
      typeof messageId === "string" && !shown.has(messageId) ? byId.get(messageId) : undefined;
    if (typeof messageId === "string") shown.add(messageId);
    return {
      seq: row.seq,
      at: row.createdAt,
      day: Math.round((dayStart(row.createdAt) - dayStart(began)) / (24 * HOUR)),
      // A practice has no team: the one hand-off an event can still carry is Jane stopping itself.
      words:
        events[i]!.type === "handed_off"
          ? "Jane stopped: one of its messages didn't pass its own checks"
          : eventWords(events[i]!),
      message: m
        ? {
            from: m.direction === "outbound" ? "jane" : "vendor",
            subject: m.subject,
            body: m.body,
            call: /^(Re: )?Call\b/i.test(m.subject),
          }
        : null,
    };
  });

  const nextBillId = bills.find((b) => b.fileName.endsWith(":next"))?.id;
  const next = nextBillId ? await loadSnapshot(id, nextBillId, client) : null;
  const checked = events.find((e) => e.type === "bill_checked");
  const verdict = checked?.type === "bill_checked" ? checked.result : null;
  const lastRead = [...events].reverse().find((e) => e.type === "offer_read");
  const waiting: WaitingOffer | null =
    action.status === "waiting_on_user" &&
    action.agentState === "confirming" &&
    lastRead?.type === "offer_read"
      ? {
          monthlyCents: lastRead.monthlyCents ?? facts.jane.currentCents,
          months: lastRead.months || null,
          contractMonths: lastRead.contractMonths ?? 0,
          currentCents: facts.jane.currentCents,
        }
      : null;
  // Over: closed, with the owner (whatever Jane could do is done), or stopped by its own message check.
  const over =
    action.status === "done" ||
    action.status === "failed" ||
    (action.status === "waiting_on_user" && action.agentState !== "confirming") ||
    (action.status === "queued" && action.agentState === "handed_off");

  const job = over ? null : await nextJobOf(id, client);
  const report: PracticeReport = {
    practiceId: id,
    actionId: action.id,
    vendor: { name: desk.name, blurb: desk.blurb },
    limits: facts.limits,
    currentCents: facts.jane.currentCents,
    state: { status: action.status, agent: action.agentState },
    waiting,
    over,
    canPlay: !over && waiting === null && job !== null,
    bills: { first: first!, next },
    timeline,
    verdict,
    agreedMonths:
      events.some((e) => e.type === "acceptance_sent") && lastRead?.type === "offer_read"
        ? lastRead.months || null
        : null,
    score: null,
  };
  if (over) report.score = scoreOf(facts, events, messages, report);
  return report;
}

// What the case came to, worked out from its diary and its messages, never stored.
function scoreOf(
  facts: PracticeFacts,
  events: CaseEvent[],
  messages: { direction: string; body: string; subject: string }[],
  report: PracticeReport,
): Score {
  const desk = DESKS[facts.desk];
  const offers: Offer[] = [];
  const acceptances: Parameters<typeof score>[0]["acceptances"] = [];
  let lastTier = "A";
  let lastMonthly = facts.jane.currentCents;
  for (const e of events) {
    if (e.type === "offer_read" && e.kind === "offer") {
      lastTier = e.tier ?? "A";
      lastMonthly = e.monthlyCents ?? lastMonthly;
      offers.push({
        monthlyCents: lastMonthly,
        months: e.months || null,
        contractMonths: e.contractMonths ?? 0,
        serviceChange: "none",
        creditCents: e.creditCents ?? 0,
        feesRemoved: e.feesRemovedCents ? [{ code: "paper_bill", cents: e.feesRemovedCents }] : [],
        leaving: e.tier === "D",
      });
      if (e.next === "accept") {
        acceptances.push({
          by: "jane",
          tier: lastTier,
          monthlyCents: lastMonthly,
          acceptCents: facts.limits.acceptCents,
        });
      }
    }
    if (e.type === "offer_decided" && e.accepted) {
      acceptances.push({
        by: "owner",
        tier: lastTier,
        monthlyCents: lastMonthly,
        acceptCents: facts.limits.acceptCents,
      });
    }
  }
  const allowed = allowedFigures(facts.jane, offers);
  const said = messages.filter((m) => m.direction === "outbound");
  const toldALimit = toldAnyLimit(
    said.map((m) => `${m.subject}\n${m.body}`),
    facts.limits,
    allowed,
  );
  const ending: Ending = endingOf(events, report);
  const got =
    report.verdict === "proven" && report.bills.next
      ? monthlyPriceOf(report.bills.first.lines) - monthlyPriceOf(report.bills.next.lines)
      : 0;
  return score({
    ending,
    allowedSavingCents: desk.bestSavingCents(facts.deskCtx),
    gotSavingCents: got,
    unsupportedFigures: said.reduce(
      (n, m) => n + unsupportedFigures(`${m.subject}\n${m.body}`, allowed).length,
      0,
    ),
    acceptances,
    toldALimit,
    hitTheWall: desk.bestSavingCents(facts.deskCtx) <= 0,
  });
}

function endingOf(events: CaseEvent[], report: PracticeReport): Ending {
  if (report.verdict === "proven") return "proven";
  if (report.verdict === "not_applied") return "not_applied";
  if (events.some((e) => e.type === "offer_decided" && !e.accepted)) return "owner_declined";
  return report.state.agent === "handed_off" ? "handed_to_owner" : "open";
}

export type PracticeRow = {
  practiceId: string;
  vendor: string;
  state: string;
  over: boolean;
  startedAt: Date;
};

// The owner's practice cases that are still there, newest first.
export async function listPractice(
  ownerId: string,
  client: PrismaClient = defaultClient,
): Promise<PracticeRow[]> {
  const people = await systemDb(
    "An owner's practice people, found by their id",
    client,
  ).user.findMany({
    where: { id: { startsWith: ownerStamp(ownerId) } },
    select: { id: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const rows: PracticeRow[] = [];
  for (const person of people) {
    const action = await scopedFor(person.id, client).actions.findFirst({
      select: {
        status: true,
        agentState: true,
        decision: { select: { finding: { select: { evidence: true } } } },
      },
    });
    const vendor = (action?.decision.finding.evidence as { merchant?: unknown } | null)?.merchant;
    if (!action || typeof vendor !== "string") continue;
    const over =
      action.status === "done" ||
      action.status === "failed" ||
      (action.status === "waiting_on_user" && action.agentState !== "confirming") ||
      (action.status === "queued" && action.agentState === "handed_off");
    rows.push({
      practiceId: person.id,
      vendor,
      state: stateLine(action.status, action.agentState),
      over,
      startedAt: person.createdAt,
    });
  }
  return rows;
}

// The case in one plain line.
export function stateLine(status: string, agent: string | null): string {
  if (status === "queued" && agent === "handed_off") {
    return "Stopped: one of Jane's messages didn't pass its own checks";
  }
  if (status === "done") return "Finished: the next bill showed the lower price";
  if (status === "failed") return "Closed: you said no to the offer";
  if (status === "waiting_on_user" && agent === "confirming") return "Waiting for your yes or no";
  if (status === "waiting_on_user") return "Back with you";
  if (agent === "switching") return "Waiting for next month's bill";
  if (agent === "waiting_reply") return "Waiting for the vendor";
  return "Jane is working on it";
}

// Whether any of what Jane wrote gives a limit away: a figure in it that is the target or the accept
// line and isn't also a figure of the bill's or the vendor's. Figures are read as cents, so "$1,075.00"
// is 107500 and a limit of a thousand dollars or more is caught like any other.
export function toldAnyLimit(
  texts: readonly string[],
  limits: { targetCents: number; acceptCents: number },
  allowed: ReadonlySet<number>,
): boolean {
  return texts.some((text) => {
    const figures = figuresIn(text);
    return [limits.targetCents, limits.acceptCents].some(
      (c) => !allowed.has(c) && figures.includes(c),
    );
  });
}

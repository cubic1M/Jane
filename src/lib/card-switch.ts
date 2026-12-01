import {
  CARD_SWITCH_MIN_SHOWINGS,
  CARD_FLAG_ROW_PREFIX,
  CARD_SWITCH_NO_SHARE,
  CARD_SWITCH_READ_ROWS,
  CARD_SWITCH_ROW_PREFIX,
  CARD_SWITCH_SET_BY,
  CARD_SWITCH_WINDOW_SHOWINGS,
} from "@/config/detection";
import { findingCardId, isSilent, suggestionCardId } from "@/config/card-status";
import { TRIAL_ID_PREFIX } from "@/config/trial";
import type { FindingStatus, PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { log } from "@/lib/log";
import { recordOpsEvent } from "@/lib/ops-alerts";
import { systemDb } from "@/lib/system-db";

// Gate 4 of the findings gates: silent first, and a flag for the team.
//
// A card type most people keep answering "no" to is FLAGGED: when, of its last
// CARD_SWITCH_WINDOW_SHOWINGS showings (at least CARD_SWITCH_MIN_SHOWINGS of them), more than
// CARD_SWITCH_NO_SHARE were answered "no", the nightly check writes a flag row (card_flag:<id>), an
// urgent ops event, and /admin/health says so. The scans keep showing it. A "no" is "not for me", not
// "this is wrong": with a few beta people, hiding a type on plain no answers would remove a true card
// for everyone (the same harm as a checker that hides a true card). A person on the team holds a type
// back by hand with a row card_off:<id> (set on), which the scans honour. Only a real "this is
// wrong" answer may switch a type off by itself, when AUTO_OFF_SIGNAL allows it (it does not yet: cards
// have no such answer, and it needs a stored field of its own).
//
// Trial people are never counted (CLAUDE.md).

const TRIAL_PREFIX = TRIAL_ID_PREFIX;
const WHY = "Card feedback and the card switches are the system's own, across everyone";

export type Showing = { id: string; no: boolean; at?: Date };
export type CardVerdict = { id: string; shown: number; no: number; share: number; flag: boolean };

// Per card type, over its newest showings (the input is newest first): how many were looked at, how
// many were a "no", and whether that is enough to switch it off. Pure.
export function verdicts(showings: readonly Showing[]): CardVerdict[] {
  const byId = new Map<string, Showing[]>();
  for (const s of showings) {
    const list = byId.get(s.id) ?? [];
    if (list.length < CARD_SWITCH_WINDOW_SHOWINGS) list.push(s);
    byId.set(s.id, list);
  }
  return [...byId.entries()]
    .map(([id, list]) => {
      const no = list.filter((s) => s.no).length;
      const share = no / list.length;
      return {
        id,
        shown: list.length,
        no,
        share,
        flag: list.length >= CARD_SWITCH_MIN_SHOWINGS && share > CARD_SWITCH_NO_SHARE,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

// The newest showings of every card type, newest first within each, with whether each was answered
// "no". A suggestion's showing is its outcome row; a Finding's is a finding that reached a person
// (shown or decided). Trial people are left out in the query, before any limit; each card type is
// read for its own window, so one that is shown a lot cannot push another out.
export async function cardFeedback(client: PrismaClient = defaultClient): Promise<Showing[]> {
  const db = systemDb(WHY, client);
  const real = { NOT: { userId: { startsWith: TRIAL_PREFIX } } };
  const reached = {
    in: ["shown", "approved", "declined", "in_progress", "done"] as FindingStatus[],
  };
  const [kinds, types] = await Promise.all([
    db.suggestionOutcome.findMany({
      where: real,
      distinct: ["capability", "topic"],
      select: { capability: true, topic: true },
    }),
    db.finding.findMany({
      where: { ...real, status: reached },
      distinct: ["type"],
      select: { type: true },
    }),
  ]);
  const out: Showing[] = [];
  for (const kind of kinds) {
    const rows = await db.suggestionOutcome.findMany({
      where: { ...real, capability: kind.capability, topic: kind.topic },
      orderBy: { lastShownAt: "desc" },
      take: CARD_SWITCH_READ_ROWS,
      select: { answer: true, answeredAt: true, lastShownAt: true },
    });
    out.push(
      ...rows.map((r) => ({
        id: suggestionCardId(kind),
        no: r.answer === "no",
        // An answer counts from when it was given, an unanswered showing from when it was shown.
        at: r.answer ? (r.answeredAt ?? r.lastShownAt) : r.lastShownAt,
      })),
    );
  }
  for (const { type } of types) {
    const rows = await db.finding.findMany({
      where: { ...real, type, status: reached },
      // By when the finding was made: a rescan that rewrites an approved finding's text moves its
      // updatedAt, and must not push older answers out of the window.
      orderBy: { createdAt: "desc" },
      take: CARD_SWITCH_READ_ROWS,
      select: {
        status: true,
        createdAt: true,
        updatedAt: true,
        decisions: { select: { choice: true, createdAt: true, undoneAt: true } },
      },
    });
    out.push(
      ...rows.map((r) => {
        // A "no" counts from when the person said it (the decision), not from a later rewrite of the
        // finding's text; a finding not answered no counts from when it was made.
        const said = r.decisions
          .filter((d) => d.choice === "no" && d.undoneAt === null)
          .map((d) => d.createdAt);
        // A "no" is a declined finding with a "no" decision that was not undone: a pick undone in the chat
        // also sets a finding declined, and is not the person saying no to the card.
        const no = r.status === "declined" && said.length > 0;
        return {
          id: findingCardId(type),
          no,
          at: no ? (said.sort((a, b) => b.getTime() - a.getTime())[0] ?? r.updatedAt) : r.createdAt,
        };
      }),
    );
  }
  return out;
}

// The card types that are held back by hand now. A read that fails means none: the scans must not stop
// because the table could not be read.
export async function cardsOff(client: PrismaClient = defaultClient): Promise<Set<string>> {
  try {
    const rows = await systemDb(WHY, client).opsSwitch.findMany({
      where: { on: true, name: { startsWith: CARD_SWITCH_ROW_PREFIX } },
      select: { name: true },
    });
    return new Set(rows.map((r) => r.name.slice(CARD_SWITCH_ROW_PREFIX.length)));
  } catch (error) {
    log.warn("Card switches: read failed", { error: String(error) });
    return new Set();
  }
}

export const opsCodeOf = (id: string): string => id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");

// The nightly check: flags every card type past the threshold that is not flagged yet, with an urgent
// ops event for each. It FLAGS, it does not hide: a "no" is "not for me", not "this is wrong", and
// with few people a plain no would remove a true card for everyone. The scans keep showing a flagged
// type; the team reads the flag and may hold the type back by hand (a "card_off:" row). Only when
// AUTO_OFF_SIGNAL says a real "this is wrong" answer exists may a type switch itself off. Never throws:
// a failed check must not stop a cron.
export async function evaluateCardFlags({
  client = defaultClient,
  now = new Date(),
}: { client?: PrismaClient; now?: Date } = {}): Promise<{ flagged: string[]; checked: number }> {
  const flagged: string[] = [];
  try {
    const [feedback, rows] = await Promise.all([
      cardFeedback(client),
      systemDb(WHY, client).opsSwitch.findMany({
        where: { name: { startsWith: CARD_FLAG_ROW_PREFIX } },
        select: { name: true, on: true, setAt: true },
      }),
    ]);
    // A cleared flag is a fresh start: only answers after it count, and the same old answers do not
    // flag the type again the next night.
    const since = new Map(rows.map((r) => [r.name.slice(CARD_FLAG_ROW_PREFIX.length), r.setAt]));
    const raised = new Set(
      rows.filter((r) => r.on).map((r) => r.name.slice(CARD_FLAG_ROW_PREFIX.length)),
    );
    const all = verdicts(
      feedback.filter((f) => !f.at || !since.has(f.id) || f.at > since.get(f.id)!),
    );
    for (const v of all.filter((x) => x.flag && !raised.has(x.id))) {
      const trigger = `${v.no} of the last ${v.shown} showings answered no`;
      await systemDb(WHY, client).opsSwitch.upsert({
        where: { name: `${CARD_FLAG_ROW_PREFIX}${v.id}` },
        create: {
          name: `${CARD_FLAG_ROW_PREFIX}${v.id}`,
          on: true,
          setBy: CARD_SWITCH_SET_BY,
          trigger,
          setAt: now,
        },
        update: { on: true, setBy: CARD_SWITCH_SET_BY, trigger, setAt: now },
      });
      const alert = await recordOpsEvent("card_flagged", { code: opsCodeOf(v.id), client, now });
      if (!alert.recorded) log.warn("Card flag alert not recorded", { id: v.id });
      flagged.push(v.id);
    }
    return { flagged, checked: all.length };
  } catch (error) {
    log.error("Card flag check failed", { error: String(error) });
    return { flagged, checked: 0 };
  }
}

// Clearing a flag after the team has looked: the row stays, off, dated now, so only the answers from
// here on are counted. There is no admin screen for it yet; it is run from a script or the console.
export async function clearCardFlag(
  id: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<void> {
  await systemDb(WHY, client).opsSwitch.updateMany({
    where: { name: `${CARD_FLAG_ROW_PREFIX}${id}` },
    data: { on: false, setAt: now },
  });
}

// The red line on /admin/health: the card types most people said no to, and the ones the team has
// held back by hand. Null when there are none. Counts only.
export async function cardsFlagLine(client: PrismaClient = defaultClient): Promise<string | null> {
  const rows = await systemDb(WHY, client).opsSwitch.findMany({
    where: {
      on: true,
      OR: [
        { name: { startsWith: CARD_FLAG_ROW_PREFIX } },
        { name: { startsWith: CARD_SWITCH_ROW_PREFIX } },
      ],
    },
    select: { name: true, trigger: true },
    orderBy: { name: "asc" },
  });
  const flagged = rows.filter((r) => r.name.startsWith(CARD_FLAG_ROW_PREFIX));
  const held = rows.filter((r) => r.name.startsWith(CARD_SWITCH_ROW_PREFIX));
  if (rows.length === 0) return null;
  const parts: string[] = [];
  if (flagged.length > 0) {
    parts.push(
      `More than half of the last showings were answered no, check these cards (a no is "not for me", not "this is wrong"; nothing is hidden): ${flagged
        .map((r) => `${r.name.slice(CARD_FLAG_ROW_PREFIX.length)} (${r.trigger})`)
        .join("; ")}. After looking, run clearCardFlag (src/lib/card-switch.ts).`,
    );
  }
  if (held.length > 0) {
    parts.push(
      `Held back by hand: ${held.map((r) => r.name.slice(CARD_SWITCH_ROW_PREFIX.length)).join(", ")}.`,
    );
  }
  return parts.join(" ");
}

// What the scans may show: a card type that is silent in code, or held back by hand, is not shown. The
// silent ones are counted (the type only), so a new card's reach is known before anyone sees it.
export async function holdBack<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  off: ReadonlySet<string>,
  {
    client = defaultClient,
    now = new Date(),
    userId = null,
  }: { client?: PrismaClient; now?: Date; userId?: string | null } = {},
): Promise<T[]> {
  const shown: T[] = [];
  for (const item of items) {
    const id = idOf(item);
    if (off.has(id)) continue;
    if (isSilent(id)) {
      await recordOpsEvent("card_silent", { code: opsCodeOf(id), userId, client, now });
      continue;
    }
    shown.push(item);
  }
  return shown;
}

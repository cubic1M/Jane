import {
  CARD_SWITCH_MIN_SHOWINGS,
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

// Gate 4 of the findings gates: silent first, and auto-off.
//
// A card type a person keeps answering "no" to switches itself off: when, of its last
// CARD_SWITCH_WINDOW_SHOWINGS showings (at least CARD_SWITCH_MIN_SHOWINGS of them), more than
// CARD_SWITCH_NO_SHARE were answered "no", the nightly check writes a row in the ops switches table
// (card_off:<id>), emails the team (the ops alert) and /admin/health says so. The scans leave a card
// of that type out until someone deletes the row.
//
// What is recorded today is a "no" (a Finding's declined decision, a suggestion's answer "no"); a
// separate "this is wrong" on a card is not stored (only the tax estimate's ladder has one), so the
// counter counts a "no" and /admin says so. Trial people are never counted (CLAUDE.md).

const TRIAL_PREFIX = TRIAL_ID_PREFIX;
const WHY = "Card feedback and the card switches are the system's own, across everyone";

export type Showing = { id: string; no: boolean; at?: Date };
export type CardVerdict = { id: string; shown: number; no: number; share: number; off: boolean };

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
        off: list.length >= CARD_SWITCH_MIN_SHOWINGS && share > CARD_SWITCH_NO_SHARE,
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

// The card types that are switched off now. A read that fails means none: the scans must not stop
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

// The nightly check: switches off every card type past the threshold that is not off yet, with an
// ops alert for each. Returns who it switched off. Never throws: a failed check must not stop a cron.
export async function evaluateCardSwitches({
  client = defaultClient,
  now = new Date(),
}: { client?: PrismaClient; now?: Date } = {}): Promise<{
  switchedOff: string[];
  checked: number;
}> {
  const switchedOff: string[] = [];
  try {
    const [feedback, already, rows] = await Promise.all([
      cardFeedback(client),
      cardsOff(client),
      systemDb(WHY, client).opsSwitch.findMany({
        where: { name: { startsWith: CARD_SWITCH_ROW_PREFIX } },
        select: { name: true, setAt: true },
      }),
    ]);
    // A row kept and set off ("bring it back") is a fresh start: only answers after it count, so the
    // same old answers do not switch the type off again the next night.
    const since = new Map(rows.map((r) => [r.name.slice(CARD_SWITCH_ROW_PREFIX.length), r.setAt]));
    const all = verdicts(
      feedback.filter((f) => !f.at || !since.has(f.id) || f.at > since.get(f.id)!),
    );
    for (const v of all.filter((x) => x.off && !already.has(x.id))) {
      await systemDb(WHY, client).opsSwitch.upsert({
        where: { name: `${CARD_SWITCH_ROW_PREFIX}${v.id}` },
        create: {
          name: `${CARD_SWITCH_ROW_PREFIX}${v.id}`,
          on: true,
          setBy: CARD_SWITCH_SET_BY,
          trigger: `${v.no} of the last ${v.shown} showings answered no`,
          setAt: now,
        },
        update: {
          on: true,
          setBy: CARD_SWITCH_SET_BY,
          trigger: `${v.no} of the last ${v.shown} showings answered no`,
          setAt: now,
        },
      });
      // The switch is the safe side: if the alert could not be written, the type stays off and the
      // line on /admin/health still says so.
      const alert = await recordOpsEvent("card_switched_off", {
        code: opsCodeOf(v.id),
        client,
        now,
      });
      if (!alert.recorded) log.warn("Card switch alert not recorded", { id: v.id });
      switchedOff.push(v.id);
    }
    return { switchedOff, checked: all.length };
  } catch (error) {
    // What was switched off before the failure stays off, and is reported.
    log.error("Card switch check failed", { error: String(error) });
    return { switchedOff, checked: 0 };
  }
}

// Bringing a switched-off card type back: the row stays, off, dated now, so only the answers from here
// on are counted and the old ones do not switch it off again the next night. There is no admin
// screen for it yet; it is run from a script or the database console.
export async function bringCardBack(
  id: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<void> {
  await systemDb(WHY, client).opsSwitch.updateMany({
    where: { name: `${CARD_SWITCH_ROW_PREFIX}${id}` },
    data: { on: false, setAt: now },
  });
}

// The red line on /admin/health: the card types the people's answers switched off, with the share.
// Null when none is. Counts only.
export async function cardsOffLine(client: PrismaClient = defaultClient): Promise<string | null> {
  const rows = await systemDb(WHY, client).opsSwitch.findMany({
    where: { on: true, name: { startsWith: CARD_SWITCH_ROW_PREFIX } },
    select: { name: true, trigger: true },
    orderBy: { name: "asc" },
  });
  if (rows.length === 0) return null;
  const list = rows
    .map((r) => `${r.name.slice(CARD_SWITCH_ROW_PREFIX.length)} (${r.trigger})`)
    .join("; ");
  return `Cards switched off by their answers (a no is counted; a separate "this is wrong" is not stored): ${list}. To bring one back, run bringCardBack (src/lib/card-switch.ts): only answers after that count.`;
}

// What the scans may show: a card type that is silent in code, or switched off, is held back. The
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

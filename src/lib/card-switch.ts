import {
  CARD_SWITCH_MIN_SHOWINGS,
  CARD_SWITCH_NO_SHARE,
  CARD_SWITCH_READ_ROWS,
  CARD_SWITCH_ROW_PREFIX,
  CARD_SWITCH_SET_BY,
  CARD_SWITCH_WINDOW_SHOWINGS,
} from "@/config/detection";
import { findingCardId, isSilent, suggestionCardId } from "@/config/card-status";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { log } from "@/lib/log";
import { recordOpsEvent } from "@/lib/ops-alerts";
import { systemDb } from "@/lib/system-db";
import { isTrialUser } from "@/lib/trial-ids";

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

const WHY = "Card feedback and the card switches are the system's own, across everyone";

export type Showing = { id: string; no: boolean };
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

// The newest showings of every card type, with whether each was answered "no". A suggestion's
// showing is its outcome row; a Finding's is a finding that reached a person (shown or decided).
export async function cardFeedback(client: PrismaClient = defaultClient): Promise<Showing[]> {
  const db = systemDb(WHY, client);
  const [outcomes, findings] = await Promise.all([
    db.suggestionOutcome.findMany({
      orderBy: { lastShownAt: "desc" },
      take: CARD_SWITCH_READ_ROWS,
      select: { userId: true, capability: true, topic: true, answer: true },
    }),
    db.finding.findMany({
      where: { status: { in: ["shown", "approved", "declined", "in_progress", "done"] } },
      orderBy: { updatedAt: "desc" },
      take: CARD_SWITCH_READ_ROWS,
      select: { userId: true, type: true, status: true },
    }),
  ]);
  return [
    ...outcomes
      .filter((o) => !isTrialUser(o.userId))
      .map((o) => ({ id: suggestionCardId(o), no: o.answer === "no" })),
    ...findings
      .filter((f) => !isTrialUser(f.userId))
      .map((f) => ({ id: findingCardId(f.type), no: f.status === "declined" })),
  ];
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
  try {
    const [feedback, already] = await Promise.all([cardFeedback(client), cardsOff(client)]);
    const all = verdicts(feedback);
    const switchedOff: string[] = [];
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
      await recordOpsEvent("card_switched_off", { code: opsCodeOf(v.id), client, now });
      switchedOff.push(v.id);
    }
    return { switchedOff, checked: all.length };
  } catch (error) {
    log.error("Card switch check failed", { error: String(error) });
    return { switchedOff: [], checked: 0 };
  }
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
  return `Cards switched off by their answers (a no is counted; a separate "this is wrong" is not stored): ${list}. Delete the row in ops switches to bring one back.`;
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

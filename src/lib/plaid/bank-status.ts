import type { PrismaClient } from "@/generated/prisma/client";
import { HIDDEN_ITEM_STATUSES } from "@/config/plaid";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { momentLabel } from "@/lib/day-label";
import { timezoneOf } from "@/lib/today";
import { fullHistoryState, type RefusalWait } from "./history";
import { ITEM_STATUS } from "./sync";

// What a linked bank needs from the person, said calmly and honestly (the founder: "Your bank
// needs you to sign in again"): a sign-in (Link's update mode), new accounts to share, or an
// outage that left the data behind, each with how old the data is. Pure, but for the loader.

const HOUR_MS = 60 * 60 * 1000;

// "3 days ago", "yesterday", "5 hours ago": how old something is, in words.
export function updatedAgo(when: Date | null, now: Date): string {
  if (!when) return "not yet";
  const hours = Math.floor((now.getTime() - when.getTime()) / HOUR_MS);
  if (hours < 1) return "just now";
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

// Plaid's error codes, in plain words: what happened at the bank.
function troubleWords(code: string): string {
  if (
    /^INSTITUTION_(DOWN|NOT_RESPONDING|NOT_AVAILABLE)$/.test(code) ||
    code === "PLANNED_MAINTENANCE"
  )
    return "isn't answering right now";
  if (code.endsWith("_LIMIT") || code === "RATE_LIMIT") return "asked us to slow down";
  return "couldn't be read the last time we tried";
}

export type BankItem = {
  id: string;
  name: string | null;
  status: string;
  lastSyncedAt: Date | null;
  newAccountsAvailable: boolean;
  lastErrorCode: string | null;
  // Plaid's PENDING_DISCONNECT / PENDING_EXPIRATION deadline, if one is coming.
  reconnectBy?: Date | null;
};

export type BankNotice = {
  itemId: string;
  kind:
    | "sign_in"
    | "reconnect_soon"
    | "new_accounts"
    | "trouble"
    | "full_history"
    | "full_history_waiting";
  title: string;
  words: string;
  // Opens Plaid Link in update mode for this bank, or for "full_history" a new link of it.
  action: string | null;
  fullHistory?: boolean;
};

// `timezone`: the person's own, so a disconnect's day is their day (Plaid gives a moment in UTC).
export function bankNotices(
  items: readonly BankItem[],
  now: Date,
  timezone = "UTC",
  // Banks that can give a longer history (src/lib/plaid/history.ts offerFullHistory).
  fullHistory: ReadonlySet<string> = new Set(),
  // Banks whose tap was refused lately, with why and when it is offered again.
  waiting: ReadonlyMap<string, RefusalWait> = new Map(),
): BankNotice[] {
  return items.flatMap((item): BankNotice[] => {
    const name = item.name ?? "Your bank";
    const age = `What you see from there was last updated ${updatedAgo(item.lastSyncedAt, now)}.`;
    if (item.status === ITEM_STATUS.loginRequired)
      return [
        {
          itemId: item.id,
          kind: "sign_in",
          title: "Your bank needs you to sign in again",
          words: `${name} paused sharing until you sign in. Nothing is wrong with your money. ${age}`,
          action: "Sign in again",
        },
      ];
    const notices: BankNotice[] = [];
    if (item.reconnectBy && item.reconnectBy > now)
      notices.push({
        itemId: item.id,
        kind: "reconnect_soon",
        title: `Sign in to ${name} again by ${momentLabel(item.reconnectBy, timezone)}`,
        words:
          "The bank asks you to sign in again, or sharing stops on that day. It takes a minute, and everything keeps updating until then.",
        action: "Sign in again",
      });
    if (item.newAccountsAvailable)
      notices.push({
        itemId: item.id,
        kind: "new_accounts",
        title: `${name} has accounts you haven't shared`,
        words: "Choose which to share, and Jane counts them too.",
        action: "Choose accounts",
      });
    if (fullHistory.has(item.id))
      notices.push({
        itemId: item.id,
        kind: "full_history",
        title: `Get my full history from ${name}`,
        words:
          "One sign-in at your bank. Jane keeps every category, tag and past balance you have, and nothing is counted twice. If anything goes wrong, nothing changes.",
        action: "Get my full history",
        fullHistory: true,
      });
    const wait = waiting.get(item.id);
    if (wait && !fullHistory.has(item.id))
      notices.push({
        itemId: item.id,
        kind: "full_history_waiting",
        title: `Jane could not get the full history from ${name} yet`,
        words:
          wait.why === "read_differs"
            ? `The longer history did not line up with what Jane already holds, so nothing was changed. Jane will offer it again after ${momentLabel(wait.until, timezone)}.`
            : `The accounts you shared were not the same as the ones Jane already has from ${name}, several times today, so nothing was changed. You can try again after ${momentLabel(wait.until, timezone)}; pick the same accounts.`,
        action: null,
      });
    if (item.lastErrorCode)
      notices.push({
        itemId: item.id,
        kind: "trouble",
        title: `${name} ${troubleWords(item.lastErrorCode)}`,
        words: `${age} Jane tries again on its own; there's nothing you need to do.`,
        action: null,
      });
    return notices;
  });
}

export async function loadBankNotices(
  userId: string,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<BankNotice[]> {
  const items = await scopedFor(userId, client).plaidItems.findMany({
    where: { status: { notIn: [...HIDDEN_ITEM_STATUSES] } },
    select: {
      id: true,
      institutionName: true,
      status: true,
      lastSyncedAt: true,
      newAccountsAvailable: true,
      lastErrorCode: true,
      reconnectBy: true,
    },
    orderBy: { createdAt: "asc" },
  });
  // Their timezone only matters for a disconnect's day, which is rare.
  const state = await fullHistoryState(userId, { client, now });
  const timezone =
    items.some((i) => i.reconnectBy) || state.waiting.size > 0
      ? await timezoneOf(userId, { client })
      : "UTC";
  return bankNotices(
    items.map((i) => ({ ...i, name: i.institutionName })),
    now,
    timezone,
    state.offers,
    state.waiting,
  );
}

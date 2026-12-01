import { CARD_CHECK_MODE } from "@/config/detection";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { systemDb } from "@/lib/system-db";

const WHY = "The checker's failure counts are the system's own records, no one's data";
const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

// The line on /admin/health about the card checkers: its mode and, by card type, how many of its checks
// failed in the last 7 days (the ops event card_check_failed, the type only). In "report" mode nothing a
// person sees is hidden; the line shows when the reports have been quiet long enough, on the evidence, to
// turn "hold" on (CARD_CHECK_MODE in src/config/detection/checks.ts).
export async function checkerLine({
  client = defaultClient,
  now = new Date(),
}: { client?: PrismaClient; now?: Date } = {}): Promise<string> {
  const rows = await systemDb(WHY, client).opsEvent.findMany({
    where: {
      kind: "card_check_failed",
      createdAt: { gte: new Date(now.getTime() - WEEK_DAYS * DAY_MS) },
    },
    select: { code: true },
  });
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.code ?? "UNKNOWN", (by.get(r.code ?? "UNKNOWN") ?? 0) + 1);
  const counts =
    by.size === 0
      ? "no failures"
      : `${rows.length} ${rows.length === 1 ? "failure" : "failures"} (${[...by]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([code, n]) => `${code} ${n}`)
          .join(", ")})`;
  return CARD_CHECK_MODE === "report"
    ? `The card checker is in report mode: it hides nothing. Last ${WEEK_DAYS} days: ${counts}. (Counts are of recorded events: each kind is capped per hour.)`
    : `The card checker is in hold mode: a card that fails is not shown. Last ${WEEK_DAYS} days: ${counts}. (Counts are of recorded events: each kind is capped per hour.)`;
}

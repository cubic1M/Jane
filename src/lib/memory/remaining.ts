import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { countRecordFacts } from "@/lib/record/list";

// What "Delete all memory" has not yet taken, said in words, for when it fails part-way: each part is
// deleted in its own step, so a failure can leave some of it. Counts only, never a value.

// What Jane learned: rows that are not a forgotten tombstone.
const FORGOTTEN = "forgotten";

export type StillThere = {
  learned: number;
  told: number;
  messages: number;
  record: number;
};

export async function stillThere(
  userId: string,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<StillThere> {
  const db = scopedFor(userId, client);
  const [learned, told, messages, record] = await Promise.all([
    db.userFacts.count({ where: { source: { not: FORGOTTEN } } }),
    // Not the system's own row (the numbers kept for Claude), which is rewritten right after a delete.
    db.janePreferences.count({ where: { kind: { not: "system" } } }),
    db.janeMessages.count({ where: { kind: { in: ["user", "reply"] } } }),
    countRecordFacts(userId, { client }),
  ]);
  return { learned, told, messages, record };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "Not everything was deleted. Still there: 2 things Jane learned, 1 chat message. Try again."
export function stillThereSentence(left: StillThere | null): string {
  if (!left) return "Not everything may have been deleted. Try again.";
  const parts = [
    left.learned > 0 && plural(left.learned, "thing Jane learned", "things Jane learned"),
    left.told > 0 && plural(left.told, "thing you told Jane", "things you told Jane"),
    left.messages > 0 && plural(left.messages, "chat message", "chat messages"),
    left.record > 0 &&
      plural(
        left.record,
        "name or email kept for filling in",
        "names and emails kept for filling in",
      ),
  ].filter((p): p is string => typeof p === "string");
  if (parts.length === 0) {
    return "The last step didn't finish, so some of it may still be there. Try again.";
  }
  return `Not everything was deleted. Still there: ${parts.join(", ")}. Try again.`;
}

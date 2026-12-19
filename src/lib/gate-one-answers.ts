import { GATE_ONE } from "@/config/gate-one";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import type { Admin } from "@/lib/concierge";
import { db as defaultClient } from "@/lib/db";
import { dayStart } from "@/lib/gate-one";
import { systemTransaction } from "@/lib/system-db";

// Gate 1's #6 (spec step 299): the founders ask linked people in conversation whether they'd let
// their own AI act on a Jane account, and enter two numbers and the day they asked on
// /admin/metrics. No names. Every entry is kept; the latest one counts (src/lib/gate-one.ts).

const WHY = "Gate 1's #6 entries are the founders' own record, tied to no person";

export type OwnAiFields = { asked: string; saidYes: string; askedOn: string };
export type OwnAiEntry = { asked: number; saidYes: number; askedOn: string };

export const OWN_AI_SAVED = "Saved. The latest entry counts for #6.";
export const OWN_AI_NOT_SAVED = "The entry wasn't saved. Try again.";

// Whole numbers from 0 to `most`, said yes no more than asked, and a real day that isn't in the
// future (UTC days, as the rest of Gate 1).
export function checkOwnAiEntry(
  fields: OwnAiFields,
  now: Date,
  most: number = GATE_ONE.ownAiMostAsked,
): { ok: true; entry: OwnAiEntry } | { ok: false; message: string } {
  const range = `a whole number from 0 to ${most.toLocaleString("en-US")}`;
  const whole = (value: string) => {
    const text = value.trim();
    return /^\d{1,9}$/.test(text) && Number(text) <= most ? Number(text) : null;
  };
  const asked = whole(fields.asked);
  if (asked === null) return { ok: false, message: `People asked must be ${range}.` };
  const saidYes = whole(fields.saidYes);
  if (saidYes === null) return { ok: false, message: `Said yes must be ${range}.` };
  if (saidYes > asked) return { ok: false, message: "Said yes can't be more than people asked." };
  const askedOn = fields.askedOn.trim();
  const day = dayStart(askedOn);
  if (!day) return { ok: false, message: "Date asked must be a real day, written YYYY-MM-DD." };
  if (day.getTime() > now.getTime()) {
    return { ok: false, message: "Date asked can't be in the future." };
  }
  return { ok: true, entry: { asked, saidYes, askedOn } };
}

// The entry and its audit row commit together, or neither does.
export async function saveOwnAiEntry(
  admin: Admin,
  entry: OwnAiEntry,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<string> {
  return systemTransaction(
    WHY,
    async (tx) => {
      const { id } = await tx.gateOneAiAnswer.create({
        data: {
          asked: entry.asked,
          saidYes: entry.saidYes,
          askedOn: new Date(`${entry.askedOn}T00:00:00Z`),
          enteredAt: now,
        },
        select: { id: true },
      });
      await logAudit(
        { type: "admin", id: admin.id },
        "gate_one_ai_answers_saved",
        { type: "gate_one_ai_answer", id },
        { asked: entry.asked, said_yes: entry.saidYes, asked_on: entry.askedOn },
        { tx },
      );
      return id;
    },
    client,
  );
}

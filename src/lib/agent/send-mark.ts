import { RESEND_KEY_WINDOW_HOURS } from "@/config/case";
import type { PrismaClient } from "@/generated/prisma/client";
import { sendMark, type MarkFacts } from "@/lib/case/choices";
import type { Decision } from "@/lib/case/decisions";
import type { SendKind } from "@/lib/case/events";
import { advanceCase, recordDecision, withCase } from "@/lib/case/log";
import { emailProvider, sendTag, type EmailProvider } from "@/lib/email";
import { wasEmailSent } from "@/lib/email-lookup";
import { scopedFor } from "@/lib/db-scoped";
import { log } from "@/lib/log";

// The mark before an email goes. An email is handed to the provider between two writes of ours, and
// a process lost between the provider accepting it and the case saying so leaves nothing that says
// whether it went. So the case logs "about to send" first (send_started, one per try), and a try
// that finds an earlier "about to send" with no outcome knows an email may be out there and doesn't
// send blindly:
//
// - Resend, retried inside its key's 24 hours: the same key is the same email, so it is sent again
//   with the key. That is as safe as asking.
// - Otherwise, and always for AgentMail, which takes no key: the provider is asked (./email-lookup.ts).
//   Found: the email is recorded as sent and nothing goes. Not found: the provider can't say, and
//   the case goes to a person (send_unknown) rather than send a second email.
//
// A provider's plain "no" (a 4xx) is an outcome too: it is logged as send_failed with a key of its
// own, so that retry is not in doubt.

const startedKey = (key: string, n: number) => `sending:${key}:${n}`;
export const failedKey = (key: string, n: number) => `failed:${key}:${n}`;

export type Marked =
  // Send it. `n` numbers this try among the key's.
  | { to: "send"; n: number }
  // The provider has it: record it as sent, send nothing.
  | { to: "record" }
  // An earlier try may have sent it and the provider can't say: a person decides. `decision` is
  // the record of that, for the hand-off to carry.
  | { to: "ask_a_person"; decision: Decision }
  // The case moved on while this was being decided: send nothing.
  | { to: "skip" };

export type MarkOptions = {
  client: PrismaClient;
  now: Date;
  lookup?: typeof wasEmailSent;
};

export async function markBeforeSending(
  userId: string,
  actionId: string,
  { key, send, to }: { key: string; send: SendKind; to: string },
  { client, now, lookup = wasEmailSent }: MarkOptions,
): Promise<Marked> {
  const rows = await scopedFor(userId, client).caseEvents.findMany({
    where: {
      actionId,
      OR: [
        { dedupeKey: { startsWith: `sending:${key}:` } },
        { dedupeKey: { startsWith: `failed:${key}:` } },
      ],
    },
    select: { dedupeKey: true, payload: true, createdAt: true },
  });
  const tries = (prefix: string) =>
    rows.filter((r) => r.dedupeKey.startsWith(prefix)).map((r) => ({ ...r, n: lastNumber(r) }));
  const started = tries("sending:");
  const refused = new Set(tries("failed:").map((r) => r.n));
  const provider = emailProvider();

  const inDoubt = started
    .filter((t) => !refused.has(t.n))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const facts: MarkFacts = {
    send,
    via: provider,
    earlierTries: started.length,
    refusedTries: refused.size,
  };
  let sameKeyStillGood = false;
  // A choice no event comes of (nothing is sent). Never what stops the send path.
  const noted = (decision: Decision) =>
    withCase(
      userId,
      actionId,
      async (tx, held) => {
        if (held) await recordDecision(tx, held, decision, { at: now });
      },
      client,
    ).catch((error) => log.error("A decision wasn't recorded", { actionId, error: String(error) }));
  for (const earlier of inDoubt) {
    const via = viaOf(earlier.payload);
    // Resend's key is still good: sending again with it can't make a second email.
    const covered =
      via === "resend" &&
      provider === "resend" &&
      now.getTime() - earlier.createdAt.getTime() < RESEND_KEY_WINDOW_HOURS * 3_600_000;
    if (covered) {
      sameKeyStillGood = true;
      continue;
    }
    const found = await lookup({ via, tag: sendTag(key), to, since: earlier.createdAt });
    if (!found) return { to: "ask_a_person", decision: sendMark("ask_a_person", facts) };
    await noted(sendMark("record", facts));
    return { to: "record" };
  }

  const n = started.length + 1;
  const moved = await advanceCase(
    userId,
    actionId,
    { type: "send_started", at: now, channel: "email", send, via: provider },
    { dedupeKey: startedKey(key, n), decision: sendMark("send", facts, { sameKeyStillGood }) },
    client,
  );
  if (moved) return { to: "send", n };
  await noted(sendMark("skip", facts, { sameKeyStillGood }));
  return { to: "skip" };
}

const lastNumber = (row: { dedupeKey: string }) => Number(row.dedupeKey.split(":").at(-1));

function viaOf(payload: unknown): EmailProvider {
  return (payload as { via?: unknown } | null)?.via === "agentmail" ? "agentmail" : "resend";
}

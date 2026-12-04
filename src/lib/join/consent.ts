import { JOIN_BOXES, JOIN_CONSENT_VERSION, type JoinBox } from "@/config/join";
import { HIDDEN_ITEM_STATUSES } from "@/config/plaid";
import type { PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { isDemoItemId } from "@/lib/plaid/demo-ids";

// The two consents of the sign-up page (/join), and how far someone has got. The phone number is
// stored on the "texts" row and goes nowhere else: no log line, audit entry or analytics event.

const BOXES = Object.keys(JOIN_BOXES) as JoinBox[];

type Options = { client?: PrismaClient; now?: Date };

// Both boxes, ticked now. Every time is a new pair of rows and the earlier pair is stamped
// revoked, so the history stays and a number corrected leaves the old consent ended.
export async function recordJoinConsents(
  userId: string,
  phone: string,
  from: { ip: string | null; userAgent: string | null },
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const rows = BOXES.map((kind) => ({
    userId,
    kind,
    phone: kind === "texts" ? phone : null,
    shownText: JOIN_BOXES[kind],
    textVersion: JOIN_CONSENT_VERSION,
    grantedAt: now,
    ip: from.ip,
    userAgent: from.userAgent,
  }));
  await scopedFor(userId, client).transaction(async (tx) => {
    await tx.joinConsents.updateMany({ where: { revokedAt: null }, data: { revokedAt: now } });
    await tx.joinConsents.createMany({ data: rows });
  });
  // A failure here fails the request, so the page never goes on to the bank without the record;
  // pressing again writes both afresh.
  for (const kind of BOXES) {
    await logAudit(
      { type: "user", id: userId },
      "join_consent_given",
      { type: "user", id: userId },
      { box: kind, version: JOIN_CONSENT_VERSION },
    );
  }
  await track(userId, "join_consents_given", { version: JOIN_CONSENT_VERSION });
}

// Consented: both boxes stand, for today's wording. Phone: the number that standing "texts" consent
// names, to show its owner on /join and nowhere else. Bank linked: a real bank, not the demo one,
// that hasn't been removed.
export async function joinStatus(
  userId: string,
  { client = defaultClient }: Pick<Options, "client"> = {},
): Promise<{ consented: boolean; phone: string | null; bankLinked: boolean }> {
  const db = scopedFor(userId, client);
  const [consents, items] = await Promise.all([
    db.joinConsents.findMany({
      where: { revokedAt: null, textVersion: JOIN_CONSENT_VERSION },
      select: { kind: true, shownText: true, phone: true },
    }),
    db.plaidItems.findMany({
      where: { status: { notIn: [...HIDDEN_ITEM_STATUSES] } },
      select: { plaidItemId: true },
    }),
  ]);
  const standing = consents.filter((c) => c.shownText === JOIN_BOXES[c.kind as JoinBox]);
  return {
    consented: BOXES.every((kind) => standing.some((c) => c.kind === kind)),
    phone: standing.find((c) => c.kind === "texts")?.phone ?? null,
    bankLinked: items.some((item) => !isDemoItemId(item.plaidItemId)),
  };
}

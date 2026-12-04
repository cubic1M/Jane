import { JOIN_BOXES, JOIN_CONSENT_VERSION, type JoinBox } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { HIDDEN_ITEM_STATUSES } from "@/config/plaid";
import type { PrismaClient } from "@/generated/prisma/client";
import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import { isDemoItemId } from "@/lib/plaid/demo-ids";
import { systemTransaction } from "@/lib/system-db";
import { acceptTerms } from "@/lib/terms";

// The two consents of the sign-up page (/join), and how far someone has got. The phone number is
// stored on the "texts" row and goes nowhere else: no log line, audit entry or analytics event.

const BOXES = Object.keys(JOIN_BOXES) as JoinBox[];

type Options = { client?: PrismaClient; now?: Date };

const SAVE_FAILED = "Saving the sign-up consents failed";

// Both boxes, ticked now. Every time is a new pair of rows and the earlier pair is stamped
// revoked, so the history stays and a number corrected leaves the old consent ended. The page says
// ticking them agrees to the Terms, so someone not on today's accepts them here too.
//
// The rows, the Terms and their audit entries are saved together or not at all: every consent is in
// the audit log. A person's own transaction can't write that log (docs/security/rls.md), so this one
// is the system's, and every statement in it names the person.
export async function recordJoinConsents(
  userId: string,
  phone: string,
  from: { ip: string | null; userAgent: string | null },
  { client = defaultClient, now }: Options = {},
): Promise<void> {
  const save = systemTransaction(
    "A person's sign-up consents, Terms and audit entries are saved together or not at all",
    async (tx) => {
      // One save of a person's boxes at a time (two tabs, a double press): without this, saves
      // that arrive together each find nothing to end and both pairs stand. The next one waits
      // here, then sees the pair before it and ends it.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`join-consents:${userId}`}, 0))`;
      const at = now ?? new Date();
      await tx.joinConsent.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: at },
      });
      await tx.joinConsent.createMany({
        data: BOXES.map((kind) => ({
          userId,
          kind,
          phone: kind === "texts" ? phone : null,
          shownText: JOIN_BOXES[kind],
          textVersion: JOIN_CONSENT_VERSION,
          grantedAt: at,
          ip: from.ip,
          userAgent: from.userAgent,
        })),
      });
      for (const kind of BOXES) {
        await logAudit(
          { type: "user", id: userId },
          "join_consent_given",
          { type: "user", id: userId },
          { box: kind, version: JOIN_CONSENT_VERSION },
          { tx },
        );
      }
      const { termsVersion } = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { termsVersion: true },
      });
      if (termsVersion !== TERMS_VERSION) await acceptTerms(userId, { via: "join", now: at, tx });
    },
    client,
  );
  await save.catch((error: unknown) => {
    // A database error can quote what it was given, the phone number among it: only its kind goes
    // to the log, and nothing of it goes further.
    log.error(SAVE_FAILED, { error: error instanceof Error ? error.name : "unknown" });
    throw new Error(SAVE_FAILED);
  });
  // Counting the step is no part of the save: that is done, whatever becomes of the count.
  await track(userId, "join_consents_given", { version: JOIN_CONSENT_VERSION }).catch(
    (error: unknown) => {
      log.error("Counting the sign-up consents failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    },
  );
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

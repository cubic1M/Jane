import { TERMS_VERSION } from "@/config/legal";
import type { PrismaClient } from "@/generated/prisma/client";
import { logAudit } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { systemDb, type SystemTx } from "@/lib/system-db";

// Records that a person accepted the current Terms and Privacy Policy.

// Carries a sign-up's consent across the magic link or Google redirect, until the account
// exists. If the link is opened elsewhere, the person accepts on /terms/accept instead.
export const TERMS_COOKIE = "fc_terms";

export async function acceptTerms(
  userId: string,
  {
    client = defaultClient,
    now = new Date(),
    via,
    // A system transaction to record it in, with what it is part of (the sign-up page's save): the
    // acceptance and its audit entry then commit together or not at all.
    tx,
  }: {
    client?: PrismaClient;
    now?: Date;
    via: "signup" | "prompt" | "trial" | "join";
    tx?: SystemTx;
  },
): Promise<void> {
  const db = tx ?? systemDb("A person's own row: jane_rls only reads users", client);
  await db.user.update({
    where: { id: userId },
    data: { termsVersion: TERMS_VERSION, termsAcceptedAt: now },
  });
  await logAudit(
    { type: "user", id: userId },
    "terms_accepted",
    { type: "user", id: userId },
    { version: TERMS_VERSION, via },
    ...(tx ? [{ tx }] : []),
  );
}

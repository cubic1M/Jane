import { JANE_DETAILS, LETTER_REVIEWED_VERSION } from "@/config/letter";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { isoDay } from "@/lib/dates";
import { todayOf } from "@/lib/today";

// The one check later steps use: may Jane speak to this vendor about this account for this person, now?
// Not wired into anything yet (real business cases do not exist); only its tests import it.
//
// The answer is a letter that counts, or a reason code:
//   none                no letter was ever signed for this person, vendor and account
//   ended               the newest was ended by its owner
//   expired             the newest ran out (its last day has passed)
//   wording_unreviewed  no lawyer has read the words it was signed under (LETTER_REVIEWED_VERSION)
//   no_legal_name       the letter does not name the company Jane is, or none is registered
// In that order. While either block holds (both do today) the answer is never "valid".

export type LetterReason = "none" | "ended" | "expired" | "wording_unreviewed" | "no_legal_name";

export type LetterLike = {
  revokedAt: Date | null;
  expiresOn: Date;
  templateVersion: string;
  agentLegalName: string;
};

export type Gates = { reviewedVersion: string | null; legalName: string };
const REAL_GATES: Gates = {
  reviewedVersion: LETTER_REVIEWED_VERSION,
  legalName: JANE_DETAILS.legalName,
};

// Where a letter stands on a day, whatever the blocks: what its owner sees.
export type Life = "valid" | "ended" | "expired";
export function lifeOf(letter: Pick<LetterLike, "revokedAt" | "expiresOn">, today: string): Life {
  if (letter.revokedAt) return "ended";
  return today > isoDay(letter.expiresOn) ? "expired" : "valid";
}

// The verdict on one letter. `gates` is for tests of what happens once the blocks are lifted; the
// check below always uses the real ones.
export function verdictOf(
  letter: LetterLike,
  today: string,
  gates: Gates = REAL_GATES,
): "valid" | Exclude<LetterReason, "none"> {
  const life = lifeOf(letter, today);
  if (life !== "valid") return life;
  if (gates.reviewedVersion === null || letter.templateVersion !== gates.reviewedVersion)
    return "wording_unreviewed";
  if (gates.legalName === "" || letter.agentLegalName !== gates.legalName) return "no_legal_name";
  return "valid";
}

export type LetterCheck =
  | { ok: true; letter: { id: string; expiresOn: string; accountLast4: string } }
  | { ok: false; reason: LetterReason };

export async function checkLetter(
  userId: string,
  vendorKey: string,
  accountHash: string,
  now: Date,
  { client = defaultClient }: { client?: PrismaClient } = {},
): Promise<LetterCheck> {
  const letters = await scopedFor(userId, client).permissionLetters.findMany({
    where: { vendorKey, accountHash },
    orderBy: { signedAt: "desc" },
    select: {
      id: true,
      revokedAt: true,
      expiresOn: true,
      templateVersion: true,
      agentLegalName: true,
      accountLast4: true,
    },
  });
  if (letters.length === 0) return { ok: false, reason: "none" };
  const today = await todayOf(userId, { client, now });
  const verdicts = letters.map((letter) => ({ letter, verdict: verdictOf(letter, today) }));
  const good = verdicts.find((v) => v.verdict === "valid");
  if (good)
    return {
      ok: true,
      letter: {
        id: good.letter.id,
        expiresOn: isoDay(good.letter.expiresOn),
        accountLast4: good.letter.accountLast4,
      },
    };
  const newest = verdicts[0].verdict;
  return { ok: false, reason: newest === "valid" ? "wording_unreviewed" : newest };
}

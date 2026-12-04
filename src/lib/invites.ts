import { randomInt } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { joinPageOn } from "@/config/join";
import { SHARE_INVITES_TOTAL } from "@/config/share";
import { isAdminEmail } from "@/lib/admin-emails";
import { track } from "@/lib/analytics";
import { logAudit, SYSTEM_ACTOR } from "@/lib/audit";
import { db as defaultClient } from "@/lib/db";
import { systemDb, systemTransaction, type SystemTx } from "@/lib/system-db";

const WHY = "Invite codes are checked before sign-up, and aren't anyone's own";

// Invite codes keep the beta closed. Redeeming a code with an email puts that email on the
// beta list; Auth.js's signIn callback (src/lib/auth-gate.ts) only lets listed emails,
// existing users and ADMIN_EMAILS create accounts. BETA_INVITE_ONLY (on unless "false")
// is the switch; Try Jane's sample-data trials never need a code. A code can be locked to
// one email, and revoked; people without one can leave an email on the waitlist.

// No 0/O or 1/I/L, so codes read cleanly aloud and on paper.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

// BETA_INVITE_ONLY, on by default: only "false" (or "0") opens sign-up to everyone.
export function invitesRequired(): boolean {
  const flag = process.env.BETA_INVITE_ONLY?.trim().toLowerCase();
  return flag !== "false" && flag !== "0";
}

export { isAdminEmail };

// The sign-up page's own place on the beta list (/join, src/config/join.ts): no invite, and good
// only while that page is on. Its "code" is one nobody can type (normalizeCode refuses it), so no
// form or cookie can spend it; a founder turning it off at /admin/invites closes the way.
export const JOIN_PLACE_CODE = "JOIN-PAGE";
const JOIN_PLACE_USES = 1_000_000;

// One address's place is written by one writer at a time: /join and /signup, or a double press, can
// arrive together.
const lockPlace = (tx: SystemTx, address: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`beta-place:${address}`}, 0))`;

export function generateCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return [0, 4, 8].map((i) => chars.slice(i, i + 4).join("")).join("-");
}

// "abcd efgh-jkmn" -> "ABCD-EFGH-JKMN", or null if it can't be a code.
export function normalizeCode(input: string): string | null {
  const chars = input.toUpperCase().replace(/[\s-]/g, "");
  if (chars.length !== 12 || [...chars].some((c) => !ALPHABET.includes(c))) return null;
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

export type CodeCheck = "ok" | "invalid" | "used_up" | "expired" | "revoked" | "wrong_email";

const lower = (email: string) => email.trim().toLowerCase();

type Options = { client?: PrismaClient; now?: Date };

// `email`: who is using it, when known (a Google sign-up only learns it afterwards, and the
// signIn callback checks it then).
export async function checkCode(
  input: string,
  { client = defaultClient, now = new Date(), email }: Options & { email?: string } = {},
): Promise<CodeCheck> {
  const code = normalizeCode(input);
  const invite = code
    ? await systemDb(WHY, client).inviteCode.findUnique({
        where: { code },
        select: {
          maxUses: true,
          uses: true,
          expiresAt: true,
          revokedAt: true,
          email: true,
          sharedById: true,
        },
      })
    : null;
  if (!invite) return "invalid";
  if (invite.revokedAt) return "revoked";
  if (invite.expiresAt && invite.expiresAt <= now) return "expired";
  if (invite.email && email !== undefined && invite.email !== lower(email)) return "wrong_email";
  if (invite.uses >= invite.maxUses) return "used_up";
  if (invite.sharedById) {
    const { _sum } = await systemDb(WHY, client).inviteCode.aggregate({
      where: { sharedById: { not: null } },
      _sum: { uses: true },
    });
    if ((_sum.uses ?? 0) >= SHARE_INVITES_TOTAL) return "used_up";
  }
  return "ok";
}

// Uses one of the code's uses for this email, unless the email is already on the list.
export async function redeemInvite(
  input: string,
  email: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<CodeCheck> {
  const address = lower(email);
  const access = await systemDb(WHY, client).betaAccess.findUnique({
    where: { email: address },
    select: { inviteCode: { select: { code: true, revokedAt: true, expiresAt: true } } },
  });
  // A place held by /join isn't an invite: a real code takes it over.
  const fromJoin = access?.inviteCode?.code === JOIN_PLACE_CODE;
  const code = normalizeCode(input);
  // Already on the list: their own code still works, even used up. Asking again starts its days
  // again (runRetention), so the link just sent isn't refused for a place given up meanwhile.
  if (access && code && access.inviteCode?.code === code) {
    // A code taken back or past its date doesn't keep an unclaimed place going: its days run out.
    const { revokedAt, expiresAt } = access.inviteCode;
    if (!revokedAt && !(expiresAt && expiresAt <= now)) {
      await systemDb(WHY, client).betaAccess.updateMany({
        where: { email: address },
        data: { createdAt: now },
      });
    }
    return "ok";
  }
  // Any other code is checked as for anyone, so a made-up one can't test who is on the list.
  const check = await checkCode(input, { client, now, email: address });
  // Used up by this address's own send arriving just before (a double send): their code, as above.
  if (check === "used_up" && code) {
    const theirs = await systemDb(WHY, client).betaAccess.findFirst({
      where: { email: address, inviteCode: { code } },
      select: { id: true },
    });
    if (theirs) return "ok";
  }
  if (check !== "ok" || (access && !fromJoin)) return check;
  let inviteId: string | undefined;
  type Redeemed = "ok" | "listed" | "used_up" | "revoked";
  const why = "Invite codes are checked before sign-up, and aren't anyone's own";
  const result = await systemTransaction(
    why,
    async (tx) => {
      await lockPlace(tx, address);
      // The row next, before any count: the nightly release (retention) holds a place and then gives
      // its use back, and taking them in the other order here could leave each waiting on the other.
      await tx.$executeRaw`SELECT 1 FROM beta_access WHERE email = ${address} FOR UPDATE`;
      // Read again, now that nobody else can write it.
      const place = await tx.betaAccess.findUnique({
        where: { email: address },
        select: { inviteCode: { select: { code: true } } },
      });
      // A real invite got here first: that is the place, and nothing more is spent.
      if (place && place.inviteCode?.code !== JOIN_PLACE_CODE) return "listed" as Redeemed;
      // So has an account that exists: it is in already, and no invite is spent on it.
      if (
        place &&
        (await tx.user.findUnique({ where: { email: address }, select: { id: true } }))
      ) {
        return "listed" as Redeemed;
      }
      const invite = await tx.inviteCode.findUniqueOrThrow({
        where: { code: code as string },
        select: { id: true },
      });
      inviteId = invite.id;
      // Taking over a /join place writes two codes' rows: both are locked first, in id order, as the
      // nightly release locks the ones it gives uses back to (src/lib/retention.ts).
      if (place) {
        await tx.$executeRaw`SELECT 1 FROM invite_codes
          WHERE code IN (${code as string}, ${JOIN_PLACE_CODE}) ORDER BY id FOR NO KEY UPDATE`;
      }
      // Only takes a use if one is left and the code is still on, even with two people
      // redeeming at once or a code taken back after the check above.
      const taken = await tx.$executeRaw`
      UPDATE invite_codes SET uses = uses + 1
      WHERE id = ${invite.id} AND uses < max_uses AND revoked_at IS NULL`;
      if (taken === 0) {
        const now = await tx.inviteCode.findUnique({
          where: { id: invite.id },
          select: { revokedAt: true },
        });
        return (now?.revokedAt ? "revoked" : "used_up") as Redeemed;
      }
      if (place) {
        // The way in gets back the use this address held: the place is the real invite's now.
        await tx.inviteCode.updateMany({
          where: { code: JOIN_PLACE_CODE, uses: { gt: 0 } },
          data: { uses: { decrement: 1 } },
        });
        await tx.betaAccess.update({
          where: { email: address },
          data: { inviteCodeId: invite.id, createdAt: now },
        });
      } else {
        await tx.betaAccess.create({ data: { email: address, inviteCodeId: invite.id } });
      }
      // No account yet, so no user id: the code's id, never the email. Written here, so the use,
      // the place and its record are saved together or not at all.
      await logAudit(
        SYSTEM_ACTOR,
        "invite_redeemed",
        { type: "invite_code", id: invite.id },
        {},
        { tx },
      );
      return "ok" as Redeemed;
    },
    client,
  );
  if (result === "ok") await track(null, "invite_redeemed", { invite_id: inviteId! });
  return result === "listed" ? "ok" : result;
}

// Whether this email may create an account now.
export async function mayCreateAccount(email: string, { client = defaultClient }: Options = {}) {
  if (!invitesRequired() || isAdminEmail(email)) return true;
  const address = lower(email);
  const [user, access] = await Promise.all([
    systemDb(WHY, client).user.findUnique({ where: { email: address }, select: { id: true } }),
    systemDb(WHY, client).betaAccess.findUnique({
      where: { email: address },
      select: { id: true, inviteCode: { select: { code: true, revokedAt: true } } },
    }),
  ]);
  if (user) return true;
  if (!access) return false;
  // A place from /join counts only while that page is on and its way in isn't turned off.
  if (access.inviteCode?.code !== JOIN_PLACE_CODE) return true;
  return joinPageOn() && !access.inviteCode.revokedAt;
}

// Whether all this address has is the place /join holds: no account, and no invite of its own.
export async function holdsOnlyJoinPlace(email: string, { client = defaultClient }: Options = {}) {
  const address = lower(email);
  const [user, access] = await Promise.all([
    systemDb(WHY, client).user.findUnique({ where: { email: address }, select: { id: true } }),
    systemDb(WHY, client).betaAccess.findUnique({
      where: { email: address },
      select: { inviteCode: { select: { code: true } } },
    }),
  ]);
  return !user && access?.inviteCode?.code === JOIN_PLACE_CODE;
}

// Puts an address that started signing up on /join on the beta list. Does nothing while the page
// is off. Called only for the page's own two buttons (joinWithEmail, and allowSignIn for its
// Google one). Like an invite's, the place is given up if nobody signs in with it (runRetention).
export async function holdJoinPlace(
  email: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  if (!joinPageOn()) return;
  const address = lower(email);
  const db = systemDb(WHY, client);
  if (await db.user.findUnique({ where: { email: address }, select: { id: true } })) return;
  const way = await db.inviteCode.upsert({
    where: { code: JOIN_PLACE_CODE },
    create: {
      code: JOIN_PLACE_CODE,
      maxUses: JOIN_PLACE_USES,
      note: "Sign-ups started on /join, without an invite",
    },
    update: {},
    select: { id: true, revokedAt: true },
  });
  if (way.revokedAt) return;
  // The place, its use and the audit entry go in together: a failure leaves none of them, and the
  // next try does all three.
  await systemTransaction(
    WHY,
    async (tx) => {
      await lockPlace(tx, address);
      const { count } = await tx.betaAccess.createMany({
        data: [{ email: address, inviteCodeId: way.id, createdAt: now }],
        skipDuplicates: true,
      });
      if (count === 0) {
        // Already holding a place here: asking again starts its days again. A real invite's is left.
        await tx.betaAccess.updateMany({
          where: { email: address, inviteCodeId: way.id },
          data: { createdAt: now },
        });
        return;
      }
      await tx.inviteCode.update({ where: { id: way.id }, data: { uses: { increment: 1 } } });
      // As for a redeemed invite: the code's id, never the email.
      await logAudit(
        SYSTEM_ACTOR,
        "invite_redeemed",
        { type: "invite_code", id: way.id },
        {},
        { tx },
      );
    },
    client,
  );
}

export async function createInviteCode(
  {
    maxUses,
    note,
    expiresAt,
    email = null,
    createdById = null,
  }: {
    maxUses: number;
    note: string | null;
    expiresAt: Date | null;
    email?: string | null;
    createdById?: string | null;
  },
  { client = defaultClient }: Options = {},
) {
  return systemDb(WHY, client).inviteCode.create({
    data: {
      code: generateCode(),
      maxUses,
      note,
      expiresAt,
      email: email ? lower(email) : null,
      createdById,
    },
    select: { id: true, code: true },
  });
}

// Stops a code working; the accounts already made with it stay. Null: no such code, or
// already revoked.
export async function revokeInviteCode(
  code: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<{ id: string } | null> {
  const invite = await systemDb(WHY, client).inviteCode.findUnique({
    where: { code },
    select: { id: true, revokedAt: true },
  });
  if (!invite || invite.revokedAt) return null;
  await systemDb(WHY, client).inviteCode.update({
    where: { id: invite.id },
    data: { revokedAt: now },
  });
  return { id: invite.id };
}

// The waitlist: the email is stored and nothing is sent. True when it's new on the list.
export async function joinWaitlist(
  email: string,
  { client = defaultClient }: Options = {},
): Promise<boolean> {
  const address = lower(email);
  const before = await systemDb(WHY, client).waitlistEntry.findUnique({
    where: { email: address },
    select: { id: true },
  });
  if (before) return false;
  await systemDb(WHY, client).waitlistEntry.upsert({
    where: { email: address },
    create: { email: address },
    update: {},
  });
  return true;
}

export type InviteStatus = "active" | "revoked" | "expired" | "used_up";

export function inviteStatus(
  invite: { revokedAt: Date | null; expiresAt: Date | null; uses: number; maxUses: number },
  now = new Date(),
): InviteStatus {
  if (invite.revokedAt) return "revoked";
  if (invite.expiresAt && invite.expiresAt <= now) return "expired";
  return invite.uses < invite.maxUses ? "active" : "used_up";
}

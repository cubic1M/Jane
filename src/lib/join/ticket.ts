import { createHmac, timingSafeEqual } from "node:crypto";

// Carries "this Google sign-in started on /join" across Google's redirect, where the address isn't
// known yet. Signed with AUTH_SECRET and short-lived, so a browser can't make or keep its own.
// It counts only while the page is on (src/lib/auth-gate.ts).

export const JOIN_COOKIE = "fc_join";
export const JOIN_TICKET_MINUTES = 15;

const sign = (until: number, secret: string) =>
  createHmac("sha256", secret).update(`join-sign-up:${until}`).digest("hex");

export function joinTicket(now = Date.now(), secret = process.env.AUTH_SECRET): string | null {
  if (!secret) return null;
  const until = now + JOIN_TICKET_MINUTES * 60_000;
  return `${until}.${sign(until, secret)}`;
}

export function validJoinTicket(
  value: string | undefined,
  now = Date.now(),
  secret = process.env.AUTH_SECRET,
): boolean {
  const match = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(value ?? "");
  if (!match || !secret) return false;
  const until = Number(match[1]);
  if (until <= now || until > now + JOIN_TICKET_MINUTES * 60_000) return false;
  return timingSafeEqual(Buffer.from(match[2]!), Buffer.from(sign(until, secret)));
}

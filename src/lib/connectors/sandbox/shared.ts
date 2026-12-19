import { createHash } from "node:crypto";
import { ALPACA_CANCEL_MINUTES } from "@/config/connectors";
import { formatCents } from "@/lib/money";
import { BadRequest, type ActionDetails } from "../types";

// What the sandbox adapters share (step 302, ../alpaca/). A sandbox adapter reaches a partner's
// sandbox, never its production host, and only for sample-data people (whyUnavailable in
// ../registry.ts); what it moves is the sandbox's virtual money. Restored from b4adeb942 (Lean cut
// 8, #2473) by the founders' decision of 2026-12-18, reshaped: those adapters called nobody, these
// call the sandbox.

// What a move says when it sent nothing anywhere (Alpaca's sweep with no tier to enroll in).
export const SIMULATED = "Simulated: nothing was sent.";

export const text = (details: ActionDetails, key: string): string => {
  const value = details[key];
  if (typeof value !== "string" || value.trim() === "") throw new BadRequest(`${key} is missing`);
  return value.trim().slice(0, 120);
};

export const cents = (details: ActionDetails, key: string): number => {
  const value = details[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new BadRequest(`${key} must be a positive whole number of cents`);
  }
  return value;
};

export const dollars = formatCents;

// A move's own reference for something the partner made, from the partner's id: a digest, so the
// partner's id itself is never in connector_actions.external_ref (shown on /admin/connectors),
// money_transfers.partner_ref, a note, the audit log or analytics. The same id always gives the
// same reference, so an event about it finds the move. Only for a partner's random ids (a UUID):
// never for a short number someone could guess back from its digest.
export const refOf = (prefix: string, partnerId: string): string =>
  `${prefix}_${createHash("sha256").update(partnerId).digest("hex").slice(0, 32)}`;

// Until when Jane asks the partner to take back what it sent: best effort (ALPACA_CANCEL_MINUTES).
export const cancelUntil = (now: Date): Date =>
  new Date(now.getTime() + ALPACA_CANCEL_MINUTES * 60 * 1000);

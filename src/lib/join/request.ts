import { JOIN_BOXES, JOIN_CONSENT_VERSION, JOIN_TERMS_LINE } from "@/config/join";
import { TERMS_VERSION } from "@/config/legal";
import { normalizeUsPhone } from "./phone";

// What the sign-up form sends before the bank link, and what the server asks of it. Safe in the
// browser: the form sends back the wording it showed, so nobody is recorded as agreeing to words
// that changed while their page was open.

export const SHOWN_WORDING = [
  JOIN_CONSENT_VERSION,
  TERMS_VERSION,
  JOIN_BOXES.contact,
  JOIN_BOXES.texts,
  JOIN_TERMS_LINE,
].join("\n");

// The sign-up is finished: both consents at today's wording, a real bank, and today's Terms.
export const joinFinished = (
  status: { consented: boolean; bankLinked: boolean },
  termsVersion: string | null | undefined,
) => status.consented && status.bankLinked && termsVersion === TERMS_VERSION;

// Said by the page under a field left empty: it shows no bubble of the browser's.
export const JOIN_EMAIL_MISSING = "Type your email.";
export const JOIN_PHONE_MISSING = "Type your mobile number.";
export const JOIN_BOXES_MISSING = "Tick both boxes to continue.";

export const JOIN_PHONE_WORDS = "Enter a 10-digit US phone number.";
export const JOIN_BOXES_WORDS = "Tick both boxes first.";
export const JOIN_CHANGED_WORDS = "The wording changed. Reload the page and read it again.";
export const JOIN_ACCOUNT_WORDS = "You're signed in as someone else now. Reload the page.";

export type JoinRequest =
  { ok: true; phone: string } | { ok: false; status: 400 | 409; error: string };

export function readJoinRequest(body: unknown, signedInAs: string): JoinRequest {
  const { phone, contact, texts, wording, account } = (
    body && typeof body === "object" ? body : {}
  ) as Record<string, unknown>;
  const number = typeof phone === "string" ? normalizeUsPhone(phone) : null;
  if (!number) return { ok: false, status: 400, error: JOIN_PHONE_WORDS };
  if (contact !== true || texts !== true) {
    return { ok: false, status: 400, error: JOIN_BOXES_WORDS };
  }
  if (wording !== SHOWN_WORDING) return { ok: false, status: 409, error: JOIN_CHANGED_WORDS };
  // The page names whose it is: a tab left open while the browser changed accounts saves nothing.
  if (typeof account !== "string" || account.toLowerCase() !== signedInAs.toLowerCase()) {
    return { ok: false, status: 409, error: JOIN_ACCOUNT_WORDS };
  }
  return { ok: true, phone: number };
}

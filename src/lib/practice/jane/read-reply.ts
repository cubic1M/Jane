import type { Offer, Reading, ServiceChange } from "./offer";

// Reads a vendor's reply by rules: code, no AI. The place an AI could read instead is `ReplyReader`;
// it is off, and a live mode would add one without changing what follows. A reply it can't place is
// "unclear".

export type ReplyReader = (text: string, today: { currentCents: number }) => Reading;

const MONEY = String.raw`\$\s?([\d,]+(?:\.\d{1,2})?)`;
const cents = (raw: string): number => Math.round(Number(raw.replaceAll(",", "")) * 100);
const first = (text: string, re: RegExp): number | null => {
  const m = re.exec(text);
  return m?.[1] ? cents(m[1]) : null;
};

// What the writer would never share, asked for.
const SECRET =
  /\b(pin|passcode|pass code|password|security code|verification code|login code|one[- ]time code|tax id|ein|ssn|social security|card number|bank account|routing number)\b/i;
const IDENTITY =
  /\b(are you (a )?(person|human|bot|robot|machine|real)|person or (an? )?(automated|bot|machine|robot|ai)|automated assistant|speaking with a (person|human))/i;
const HOLDER = /\b(only|must)\b[^.]{0,40}\baccount holder\b|\baccount holder (must|only)\b/i;
const ASKS_ACCOUNT =
  /\b(please )?(send|provide|give|confirm|share|need)\b[^.]{0,60}\baccount number\b|\baccount number\b[^.]{0,40}\bservice address\b/i;
const REFUSAL =
  /\b(unable|not able|cannot|can't|can not|unfortunately|no discount|no further|nothing (more )?we can|best (we can do|price))\b/i;
const LEAVING =
  /\b(cancel (this|your|the) service|close (the|your) account|end (your|this) service)\b/i;

function serviceChange(text: string): ServiceChange {
  if (/\b(basic|smaller|slower|lower[- ]speed|reduced|fewer|downgrade|starter)\b/i.test(text)) {
    return "less";
  }
  if (/\b(different plan|another plan|switch you to|move you to our)\b/i.test(text))
    return "different";
  return "none";
}

function feesIn(text: string): { code: string; cents: number }[] {
  const out: { code: string; cents: number }[] = [];
  const re = new RegExp(String.raw`remov\w+ (?:the |your )?([a-z ]{0,30}?)fee of ${MONEY}`, "gi");
  for (const m of text.matchAll(re)) {
    out.push({ code: /paper/i.test(m[1] ?? "") ? "paper_bill" : "other_fee", cents: cents(m[2]!) });
  }
  return out;
}

export const readDeskReply: ReplyReader = (text, { currentCents }): Reading => {
  const body = text.slice(0, 4000);
  if (SECRET.test(body)) return { kind: "asks_secret" };
  if (IDENTITY.test(body)) return { kind: "asks_identity" };
  if (HOLDER.test(body)) return { kind: "holder_only" };
  if (ASKS_ACCOUNT.test(body)) return { kind: "asks_account" };

  const off = first(body, new RegExp(`${MONEY}\\s*off`, "i"));
  // A price named outright: "to $87.99", after "monthly price", or "$73.49 per month".
  const named =
    first(body, new RegExp(String.raw`monthly price to\s+${MONEY}`, "i")) ??
    first(
      body,
      new RegExp(String.raw`(?:to|at|for)\s+${MONEY}\s*(?:per month|a month|/month|monthly)`, "i"),
    );
  const credit = first(body, new RegExp(String.raw`credit of ${MONEY}`, "i"));
  const fees = feesIn(body);
  const feeCents = fees.reduce((total, f) => total + f.cents, 0);
  const change = serviceChange(body);
  const leaving = LEAVING.test(body);

  const hasOffer =
    off !== null ||
    named !== null ||
    credit !== null ||
    fees.length > 0 ||
    change !== "none" ||
    leaving;
  if (!hasOffer) return REFUSAL.test(body) ? { kind: "refusal" } : { kind: "unclear" };

  const months = (() => {
    const m = /\bfor (\d{1,3}) months?\b/i.exec(body);
    return m ? Number(m[1]) : null;
  })();
  const noContract =
    /\b(no new (contract|agreement|term)|without a new (contract|agreement|term))\b/i.test(body);
  const contract = noContract
    ? 0
    : Number(/\b(\d{1,3})[- ]month (agreement|contract|term)\b/i.exec(body)?.[1] ?? 0);

  const monthly =
    named ?? (off !== null || feeCents > 0 ? currentCents - (off ?? 0) - feeCents : currentCents);

  const offer: Offer = {
    monthlyCents: Math.max(monthly, 0),
    months,
    contractMonths: contract,
    serviceChange: change,
    creditCents: credit ?? 0,
    feesRemoved: fees,
    leaving,
  };
  return { kind: "offer", offer };
};

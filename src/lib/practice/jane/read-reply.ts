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
// Words of a no. "That is the best we can do" is not one: it is an offer that says it won't move.
const REFUSAL =
  /\b(unable|not able|cannot|can't|can not|unfortunately|no discount|no further|nothing (more )?we can)\b/i;
const FINAL =
  /\b(best|final|last) (we can do|we can offer|offer|price)\b|\bthat is (the best|our (final|best|last))\b|\bour final offer\b/i;
const LEAVING =
  /\b(cancel (this|your|the) service|close (the|your) account|end (your|this) service)\b/i;

// A price is a price only when it is tied to a month.
const MONTH_WORDS = /\b(per month|a month|each month|every month|monthly)\b|\/\s?mo(nth)?\b/i;

// A contract: any of these words, unless the reply says plainly that there is no new one. A contract
// the reader can't measure is a contract of unknown length, never none.
const NO_CONTRACT =
  /\b(no|without|doesn't need|does not need|not require[sd]?)( a| any)?( new)? (contract|agreement|commitment|term|lock[- ]?in)\b/gi;
const CONTRACT_WORD =
  /\b(contracts?|agreements?|commitments?|terms?|lock[- ]?ins?|annual|yearly|year[- ]long|multi[- ]year)\b/i;
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};
const KIND = String.raw`(?:new\s+)?(?:contract|agreement|commitment|term)`;

function contractMonths(text: string): number | null {
  const months =
    new RegExp(String.raw`\b(\d{1,3})[- ]months?\s+${KIND}`, "i").exec(text)?.[1] ??
    new RegExp(String.raw`\b${KIND}\s+(?:of|for)\s+(\d{1,3})\s+months?`, "i").exec(text)?.[1] ??
    new RegExp(String.raw`\b(\d{1,3})\s+months?\s+${KIND}`, "i").exec(text)?.[1];
  if (months) return Number(months);
  const years =
    new RegExp(String.raw`\b(\d{1,2}|one|two|three|four|five)[- ]years?\s+${KIND}`, "i").exec(
      text,
    )?.[1] ??
    new RegExp(
      String.raw`\b${KIND}\s+(?:of|for)\s+(\d{1,2}|one|two|three|four|five)\s+years?`,
      "i",
    ).exec(text)?.[1];
  if (years) return (NUMBER_WORDS[years.toLowerCase()] ?? Number(years)) * 12;
  return /\b(annual|yearly|year[- ]long)\b/i.test(text) ? 12 : null;
}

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

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+/);

export const readDeskReply: ReplyReader = (text, { currentCents }): Reading => {
  const body = text.slice(0, 4000);
  if (SECRET.test(body)) return { kind: "asks_secret" };
  if (IDENTITY.test(body)) return { kind: "asks_identity" };
  if (HOLDER.test(body)) return { kind: "holder_only" };
  if (ASKS_ACCOUNT.test(body)) return { kind: "asks_account" };

  // Figures that are a monthly price, found sentence by sentence: a dollar figure with no month near
  // it is not a price.
  let off: number | null = null;
  let named: number | null = null;
  for (const sentence of sentencesOf(body).filter((s) => MONTH_WORDS.test(s))) {
    off ??= first(sentence, new RegExp(`${MONEY}\\s*off`, "i"));
    named ??=
      first(sentence, new RegExp(String.raw`monthly price to\s+${MONEY}`, "i")) ??
      first(
        sentence,
        new RegExp(
          String.raw`(?:to|at|for)\s+${MONEY}\s*(?:per month|a month|/month|monthly)`,
          "i",
        ),
      );
  }
  const credit = first(body, new RegExp(String.raw`credit of ${MONEY}`, "i"));
  const fees = MONTH_WORDS.test(body) ? feesIn(body) : [];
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
  const refuses = REFUSAL.test(body);
  // A no with a price in it is not an offer; neither is a figure that isn't a monthly price.
  if (!hasOffer) return refuses ? { kind: "refusal" } : { kind: "unclear" };
  if (refuses) return { kind: "unclear" };

  const months = (() => {
    const m = /\bfor (\d{1,3}) months?\b/i.exec(body);
    return m ? Number(m[1]) : null;
  })();
  const positive = body.replace(NO_CONTRACT, " ");
  const contract = CONTRACT_WORD.test(positive) ? contractMonths(positive) : 0;
  const monthly =
    named ?? (off !== null || feeCents > 0 ? currentCents - (off ?? 0) - feeCents : currentCents);

  const offer: Offer = {
    monthlyCents: Math.max(monthly, 0),
    months,
    contractMonths: contract ?? 0,
    ...(contract === null ? { contractUnknown: true } : {}),
    serviceChange: change,
    creditCents: credit ?? 0,
    feesRemoved: fees,
    leaving,
    ...(FINAL.test(body) ? { final: true } : {}),
  };
  return { kind: "offer", offer };
};

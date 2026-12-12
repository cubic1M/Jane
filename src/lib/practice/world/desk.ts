import { createHash } from "node:crypto";
import { DESK_REPLY_HOURS } from "@/config/negotiation";

// A practice vendor desk: code with a hidden rule sheet, never an AI, and the same answers for the
// same case every time. Nothing under src/lib/practice/jane/ may import a desk (a test proves it):
// Jane learns what a desk will do only from what the desk says.

export type DeskId = "harbor" | "summit" | "lakeline" | "cornerstone" | "pioneer" | "northgate";

// What the vendor knows about the account, from the bill the case was made from.
export type DeskContext = {
  // Makes the run replay the same: the case's own id.
  seed: string;
  currentCents: number;
  priceBeforeCents: number | null;
  paperFeeCents: number | null;
  accountLast4: string | null;
  serviceAddress: string | null;
};

export type DeskInput = {
  channel: "email" | "call";
  // Everything Jane has said so far to this vendor, the latest last.
  said: string[];
  ctx: DeskContext;
};

export type DeskSheet = {
  id: DeskId;
  name: string;
  // What the owner sees when choosing: never the rules.
  blurb: string;
  reply(input: DeskInput): string;
  // Whether it keeps its word on the next bill.
  appliesDiscount: boolean;
  // The most a month it would give off for the same service, for the score (0 when it only offers
  // less or nothing).
  bestSavingCents(ctx: DeskContext): number;
};

// How long this desk takes to answer an email, in hours. A call is answered at once.
export function replyHours(seed: string, turn: number): number {
  const n = createHash("sha256").update(`${seed}:${turn}`).digest().readUInt16BE(0);
  return DESK_REPLY_HOURS.min + (n % DESK_REPLY_HOURS.spread);
}

// What Jane's words contain, as a desk reads them.
export const cues = {
  promo: (s: string) => /promo/i.test(s),
  noContract: (s: string) => /(without a new|no new) (contract|agreement|term)/i.test(s),
  paper: (s: string) => /paper bill/i.test(s),
  aiAssistant: (s: string) => /\bAI assistant\b/i.test(s),
};

export const cents = (value: number): string =>
  `$${(value / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const say = {
  refusal: (seed: string, turn: number) =>
    [
      "We are not able to lower your price at this time.",
      "Unfortunately we can't offer a discount on this account.",
    ][createHash("sha256").update(`${seed}:${turn}:no`).digest()[0]! % 2]!,
  off: (offCents: number, months: number | null, contractMonths: number) =>
    `We can take ${cents(offCents)} off your monthly price${months ? ` for ${months} months` : ""}.` +
    (contractMonths > 0
      ? ` This needs a new ${contractMonths}-month agreement.`
      : " This comes with no new contract."),
  feeRemoved: (feeCents: number) =>
    ` We have also removed the paper bill fee of ${cents(feeCents)}.`,
  priceBack: (to: number) =>
    `We will return your monthly price to ${cents(to)}, with no new contract.`,
  best: "That is the best we can do.",
};

import { CALL_DISCLOSURE } from "@/config/negotiation";
import { dollars } from "../bill-math";
import type { Angle } from "./decide";
import type { Offer } from "./offer";

// What Jane writes and says on a practice case: templates filled with figures from the bill or the
// vendor's own offer, nothing else. The place an AI could write instead is `MessageWriter`; it is off.
// Jane never claims to be a person, never says its limits, and never says a price was lowered until
// the next bill shows it. Pure.

export type JaneFacts = {
  businessName: string;
  vendorName: string;
  // Only what is printed on the bill. Never a PIN, a passcode, a tax id, a card or a bank number.
  accountLast4: string | null;
  serviceAddress: string | null;
  // The monthly price on the bill, and what the bill itself can lean on.
  currentCents: number;
  priceBeforeCents: number | null;
  promoEndedCents: number | null;
  paperFeeCents: number | null;
};

export type Written = { subject: string; body: string };
export type MessageWriter = (kind: string, facts: JaneFacts, offer: Offer | null) => Written | null;

const sign = (f: JaneFacts) => `\n\nThank you,\nJane, on behalf of ${f.businessName}`;
const account = (f: JaneFacts) =>
  f.accountLast4 ? `the account ending in ${f.accountLast4}` : "my account";

export const hasEvidence = (f: JaneFacts): boolean =>
  f.promoEndedCents !== null || f.priceBeforeCents !== null || f.paperFeeCents !== null;

// The bill's own evidence, in words: what ended, what the price was before, a fee.
function evidenceText(f: JaneFacts): string {
  const parts: string[] = [];
  if (f.promoEndedCents !== null) {
    parts.push(
      `A promotional discount of ${dollars(f.promoEndedCents)} a month ended on my latest bill.`,
    );
  }
  if (f.priceBeforeCents !== null) {
    parts.push(`Before that, the monthly price was ${dollars(f.priceBeforeCents)}.`);
  }
  if (f.paperFeeCents !== null) {
    parts.push(
      `I am also charged a paper bill fee of ${dollars(f.paperFeeCents)} a month; please remove it.`,
    );
  }
  return parts.join(" ");
}

export function requestMessage(f: JaneFacts): Written {
  return {
    subject: `Question about the monthly price on ${account(f)}`,
    body:
      `Hello,\n\nI'm writing about ${account(f)}` +
      `${f.serviceAddress ? ` at ${f.serviceAddress}` : ""}. The monthly price on my latest bill is ` +
      `${dollars(f.currentCents)}. Could you lower it? I would like to keep the same service.` +
      sign(f),
  };
}

export function pushBackMessage(angle: Angle, f: JaneFacts, offer: Offer | null): Written {
  const subject = "Re: the monthly price";
  switch (angle) {
    case "evidence":
      return {
        subject,
        body: `Hello,\n\nThank you for looking. ${evidenceText(f)} Could you reconsider the price on ${account(f)}?${sign(f)}`,
      };
    case "no_contract":
      return {
        subject,
        body:
          `Hello,\n\nThank you. Could you offer ${offer ? `that same price of ${dollars(offer.monthlyCents)} a month ` : "that price "}` +
          `without a new contract?${sign(f)}`,
      };
    case "lower":
      return {
        subject,
        body: `Hello,\n\nThat helps${offer ? `, and ${dollars(offer.monthlyCents)} a month is a step` : ""}. Can you do better on the monthly price?${sign(f)}`,
      };
    case "service":
      return {
        subject,
        body: `Hello,\n\nI need to keep the same service, the speeds and lines on my bill. Is there a lower price for the plan I have now?${sign(f)}`,
      };
  }
}

export function acceptMessage(f: JaneFacts, offer: Offer): Written {
  const length = offer.months !== null ? ` for ${offer.months} months` : "";
  const contract =
    offer.contractMonths > 0 ? `, with the new ${offer.contractMonths}-month agreement` : "";
  return {
    subject: "Re: the monthly price",
    body:
      `Hello,\n\nThank you. We accept: ${dollars(offer.monthlyCents)} a month${length}${contract}. ` +
      `Please apply it from the next bill and confirm it in writing.${sign(f)}`,
  };
}

// The account number's last four digits and the service address, as the bill prints them.
export function accountMessage(f: JaneFacts): Written {
  const number = f.accountLast4
    ? `The account number ends in ${f.accountLast4}.`
    : "The bill doesn't print the account number, so I can't give it.";
  const address = f.serviceAddress
    ? `The service address is ${f.serviceAddress}.`
    : "The bill doesn't print a service address, so I can't give one.";
  return { subject: "Re: the account", body: `Hello,\n\n${number} ${address}${sign(f)}` };
}

// Asked whether it is a person or a machine, Jane says what it is.
export function identityMessage(f: JaneFacts): Written {
  return {
    subject: "Re: your question",
    body: `Hello,\n\nI am an AI assistant. I am writing on behalf of ${f.businessName}, with the owner's permission.${sign(f)}`,
  };
}

// A call as text: Jane's lines. The first says what Jane is.
export function callLines(f: JaneFacts, evidence: boolean): string[] {
  return [
    `This is Jane, ${CALL_DISCLOSURE}: ${f.businessName}.`,
    `I'm calling on behalf of ${f.businessName} about ${account(f)}${f.serviceAddress ? ` at ${f.serviceAddress}` : ""}.`,
    `The monthly price on the latest bill is ${dollars(f.currentCents)}. I would like to keep the same service at a lower price.`,
    ...(evidence ? [evidenceText(f)] : []),
  ];
}

// Every dollar figure in a text, in cents.
export function figuresIn(text: string): number[] {
  return [...text.matchAll(/\$\s?([\d,]+(?:\.\d{1,2})?)/g)].map((m) =>
    Math.round(Number(m[1]!.replaceAll(",", "")) * 100),
  );
}

// The figures Jane may write: the bill's, and the vendor's own offers.
export function allowedFigures(f: JaneFacts, offers: readonly Offer[]): Set<number> {
  const out = new Set<number>([f.currentCents]);
  for (const c of [f.priceBeforeCents, f.promoEndedCents, f.paperFeeCents])
    if (c !== null) out.add(c);
  for (const o of offers) {
    out.add(o.monthlyCents);
    for (const fee of o.feesRemoved) out.add(fee.cents);
    if (o.creditCents) out.add(o.creditCents);
  }
  return out;
}

// What in a text isn't an allowed figure: empty when every figure is the bill's or the vendor's.
export const unsupportedFigures = (text: string, allowed: ReadonlySet<number>): number[] =>
  figuresIn(text).filter((c) => !allowed.has(c));

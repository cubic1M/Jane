import { ANNUAL_FEE_KIT, CARD_FIRST_KIT, DIY_KITS } from "@/config/diy";
import { DIY_SUMMARIES, summaryOf } from "@/config/diy-summaries";
import { ANNUAL_FEE_WORDS } from "@/config/found-policies";
import type { ActionType, FindingType } from "@/generated/prisma/client";
import type { DecisionCard } from "./cards";
import { draftPayload, type DraftPayload } from "./drafts";

// A do-it-yourself kit: the merchant's link, steps, and an email (as a mailto link) or a
// call script, written in the person's own voice. Built from the same privacy-safe facts
// as the team's drafts; it's the person's own mail app, but there's still no reason to
// put more in it than the merchant needs.

export type KitMerchant = { name: string; cancelUrl: string | null; supportUrl: string | null };

export type Kit = {
  link: { label: string; url: string } | null;
  steps: string[];
  email: { subject: string; body: string; mailto: string } | null;
  script: string[] | null;
};

export const hasKit = (actionType: ActionType) => Boolean(DIY_KITS[actionType]);

// The card as a real account sees it (read-only mode): "What changes" says what they do,
// never "We ...". For showing only: the card's hash, and what's saved with a decision, stay
// the card as built.
// A fee finding that is only a card's annual fee gets ANNUAL_FEE_KIT.
function annualFeeOnly(descriptions: readonly string[]): boolean {
  return descriptions.length > 0 && descriptions.every((d) => ANNUAL_FEE_WORDS.test(d));
}

const feeDescriptions = (evidence: unknown): string[] => {
  const rows = (evidence as { transactions?: unknown } | null)?.transactions;
  return Array.isArray(rows)
    ? rows.map((r) => String((r as { description?: unknown })?.description ?? ""))
    : [];
};

export function selfServe(card: DecisionCard): DecisionCard {
  const annual =
    card.findingType === "bank_fees" && annualFeeOnly(card.evidence.map((r) => r.label));
  // The card's words live in their own file (src/config/diy-summaries.ts), so the kits can go.
  const summary = annual
    ? DIY_SUMMARIES.annual_fee
    : card.cardFirst
      ? DIY_SUMMARIES.card_first
      : summaryOf(card.actionType);
  return summary ? { ...card, whatChanges: summary } : card;
}

function chargeLines(payload: DraftPayload): string {
  return payload.charges
    .map((c) => `- ${c.date}: ${c.amount}${c.kind ? ` (${c.kind})` : ""}`)
    .join("\n");
}

function email(actionType: ActionType, findingType: FindingType, p: DraftPayload) {
  const merchant = p.facts.merchant ?? "your company";
  // "my Netflix subscription", or just "my subscription" when no one company is named (the
  // overlapping-services card: the person picks which; debugger 11-01, "my your company").
  const my = p.facts.merchant ? `my ${p.facts.merchant}` : "my";
  const charges = chargeLines(p);
  switch (actionType) {
    case "cancel_subscription":
      return {
        subject: "Please cancel my subscription",
        body: `Hello,\n\nPlease cancel ${my} subscription${p.facts.latestCharge ? ` (most recently charged ${p.facts.latestCharge})` : ""} and confirm the cancellation by email.\n\nThank you,`,
      };
    case "fight_price_increase":
      return {
        subject: "Question about my new price",
        body: `Hello,\n\n${my[0].toUpperCase()}${my.slice(1)} price went up${p.facts.previousPrice && p.facts.latestCharge ? ` from ${p.facts.previousPrice} to ${p.facts.latestCharge}` : ""}. Could you keep my previous price, or offer a cheaper plan with the same service?\n\nThank you,`,
      };
    case "request_refund": {
      // A double charge: one purchase stays, only the extra is owed back (debugger 10-30: the
      // email asked for both $46.18 charges, $92.36, back).
      if (findingType === "duplicate_charge" && p.charges.length > 1) {
        const extra = p.charges.slice(1);
        const same = extra.every((c) => c.amount === extra[0].amount);
        const ask =
          extra.length === 1
            ? `the extra charge of ${extra[0].amount}`
            : `the ${extra.length} extra charges${same ? ` of ${extra[0].amount} each` : ""}`;
        return {
          subject: "Refund request",
          body: `Hello,\n\nIt looks like I was charged twice for one purchase from ${merchant}:\n\n${charges}\n\nPlease check, and if so, refund ${ask}.\n\nThank you,`,
        };
      }
      const why =
        findingType === "duplicate_charge"
          ? "it looks like I was charged twice for one purchase"
          : findingType === "charge_after_cancel"
            ? `I cancelled${p.facts.cancelledOn ? ` on ${p.facts.cancelledOn}` : ""} but was still charged`
            : "it looks like a free trial turned into a charge I didn't mean to keep";
      return {
        subject: "Refund request",
        body: `Hello,\n\nPlease refund the following charges from ${merchant}; ${why}.\n\n${charges}\n\nThank you,`,
      };
    }
    case "recover_bank_fees":
      return {
        subject: "Request to refund fees",
        body: `Hello,\n\nI was charged these fees on my account:\n\n${charges}\n\nCould you refund them as a courtesy?\n\nThank you,`,
      };
    default:
      return null;
  }
}

const ANNUAL_FEE_SCRIPT = [
  "Hi, I'm calling about the annual fee on my card.",
  "I've had the card a while and I'm deciding whether to keep it.",
  "Can you waive this year's fee, or is there a credit or offer to keep the card?",
  "If not, can I move to your no-fee card and keep the same account?",
];

function script(actionType: ActionType, p: DraftPayload | null): string[] {
  if (actionType === "card_interest") {
    return [
      "Hi, I'd like to ask about the interest rate on my card.",
      "I've been a customer for a while and I'd like to keep paying this card down.",
      "Can you lower my rate, or offer a promotional rate on my balance?",
      "What would the new rate be, from when, and for how long?",
    ];
  }
  const my = p?.facts.merchant ? `my ${p.facts.merchant}` : "my";
  return [
    `Hi, I'd like to talk about ${my} bill${p?.facts.perMonth ? `, which is about ${p.facts.perMonth} a month` : ""}.`,
    "I'm looking at what other providers charge.",
    "Is there a loyalty discount, a current promotion, or a cheaper plan with the same service?",
    "What would the new monthly price be, for how long, and is there a contract or any fee?",
  ];
}

export function buildKit(
  actionType: ActionType,
  finding: { type: FindingType; evidence: unknown },
  merchant: KitMerchant | null,
): Kit | null {
  const annual = finding.type === "bank_fees" && annualFeeOnly(feeDescriptions(finding.evidence));
  const cardFirst =
    finding.type === "idle_cash" &&
    (finding.evidence as { cardInterest?: unknown } | null)?.cardInterest === true;
  const config = annual ? ANNUAL_FEE_KIT : cardFirst ? CARD_FIRST_KIT : DIY_KITS[actionType];
  if (!config) return null;
  // The facts for an email or a script, where the action has them; steps need none.
  const prepared = draftPayload(actionType, finding);

  const url =
    config.link === "cancel" ? (merchant?.cancelUrl ?? merchant?.supportUrl) : merchant?.supportUrl;
  const name = merchant?.name ?? prepared?.payload.facts.merchant ?? "the company";
  const link = url
    ? {
        label:
          config.link === "cancel" && merchant?.cancelUrl
            ? `Open ${name}'s account page`
            : `${name} support`,
        url,
      }
    : null;

  const message =
    config.message === "email" && prepared
      ? email(actionType, finding.type, prepared.payload)
      : null;
  return {
    link,
    steps: config.steps,
    email: message
      ? {
          ...message,
          mailto: `mailto:?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.body)}`,
        }
      : null,
    script:
      config.message === "call"
        ? annual
          ? ANNUAL_FEE_SCRIPT
          : script(actionType, prepared?.payload ?? null)
        : null,
  };
}

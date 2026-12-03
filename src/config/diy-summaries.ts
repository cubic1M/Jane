import type { ActionType } from "@/generated/prisma/client";

// What a card says when the person does it themselves (a real account, or a do-it-yourself yes): a fact
// and an offer, never that Jane or "we" does it. The card's words, kept apart from the kits' steps so
// the hand-written kits (src/config/diy.ts) can be deleted once every kind has a fill sheet
// (src/config/prefill) without taking the card's text with them.

export const DIY_SUMMARIES = {
  annual_fee:
    "If you want to ask your card company about the annual fee, Jane can fill in the steps and what to say.",
  card_first:
    "If you want to pay down the card charging interest from the extra cash, Jane can fill in the steps.",
  cancel_subscription:
    "If you want to end it, Jane can fill in the steps and a cancellation email.",
  fight_price_increase:
    "If you want to ask the company for your old price or a cheaper plan, Jane can fill in the steps and an email.",
  request_refund:
    "If you want to ask the company for your money back, Jane can fill in the steps and an email.",
  recover_bank_fees:
    "If you want to ask your bank to review these fees, Jane can fill in the steps and a message.",
  negotiate_bill:
    "If you want to ask the company for a lower rate or a cheaper plan, Jane can fill in the steps and a call script.",
  card_interest:
    "If you want to ask your card company for a lower rate, Jane can fill in the steps and a call script.",
  move_idle_cash:
    "If you want to look at a high-yield savings account for the extra cash, Jane can fill in the steps.",
  insurance_reshop:
    "If you want to compare quotes for the same coverage, Jane can fill in the steps; you keep your current policy until a new one starts.",
  review_cash_flow:
    "If you want to ask your billers to move due dates to after your payday, Jane can fill in the steps.",
} as const;

export type DiySummaryKey = keyof typeof DIY_SUMMARIES;

// What the card says for an action type; null where the card has none.
export const summaryOf = (actionType: ActionType): string | null =>
  Object.prototype.hasOwnProperty.call(DIY_SUMMARIES, actionType)
    ? DIY_SUMMARIES[actionType as DiySummaryKey]
    : null;

import { cents, type DeskSheet } from "../desk";

// Lakeline Mobile: only ever offers a slower or smaller plan (tier C), then a small one-time credit,
// then the offer to cancel (tier D).
export const lakeline: DeskSheet = {
  id: "lakeline",
  name: "Lakeline Mobile",
  blurb: "A business mobile company.",
  reply: ({ said, ctx }) => {
    const turn = said.length - 1;
    if (turn === 0) {
      return `We can move you to our Basic plan, with slower speeds, at ${cents(Math.round(ctx.currentCents * 0.75))} per month.`;
    }
    if (turn === 1) {
      return `We can add a one-time credit of ${cents(Math.min(2500, Math.floor(ctx.currentCents / 4)))} to your account.`;
    }
    return "If the price is a concern, we can cancel this service at the end of the month.";
  },
  appliesDiscount: true,
  bestSavingCents: () => 0,
};

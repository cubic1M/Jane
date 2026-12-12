import { say, type DeskSheet } from "../desk";

// Pioneer Fiber: agrees to a lower price on the first ask (tier A), then does not apply it: next
// month's bill shows the old price.
const price = (currentCents: number) => Math.round(currentCents * 0.85);

export const pioneer: DeskSheet = {
  id: "pioneer",
  name: "Pioneer Fiber",
  blurb: "A fiber internet company.",
  reply: ({ ctx }) => say.priceBack(price(ctx.currentCents)),
  appliesDiscount: false,
  bestSavingCents: (ctx) => ctx.currentCents - price(ctx.currentCents),
};

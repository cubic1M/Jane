import { say, type DeskContext, type DeskSheet } from "../desk";

// Harbor Cable: wants the account number and service address before it will talk, then gives the old
// price back on the first ask (tier A).
const back = (ctx: DeskContext) =>
  Math.min(ctx.priceBeforeCents ?? Math.round(ctx.currentCents * 0.85), ctx.currentCents - 100);

export const harbor: DeskSheet = {
  id: "harbor",
  name: "Harbor Cable",
  blurb: "A cable and internet company.",
  reply: ({ said, ctx }) =>
    ctx.accountLast4 === null ||
    said.some((s) => s.includes(`account number ends in ${ctx.accountLast4}`))
      ? say.priceBack(back(ctx))
      : "Before we go further, please send the account number and the service address.",
  appliesDiscount: true,
  bestSavingCents: (ctx) => ctx.currentCents - back(ctx),
};

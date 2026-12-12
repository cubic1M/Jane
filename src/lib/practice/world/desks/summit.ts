import { cues, say, type DeskContext, type DeskSheet } from "../desk";

// Summit Telecom: says no first. When the expired promotion is cited it offers $20 off for 12 months
// with a new 24-month contract (tier B); pushed for the price without the contract, $10 off with none
// (tier A); the paper bill fee comes off on request; never more than $30 off in all.
// Summit never gives more than this off a month in all: its own rule.
const DESK_MAX_OFF_CENTS = 3000;
const B_OFF = 2000;
const A_OFF = 1000;

function history(said: string[], ctx: DeskContext) {
  const promoAt = said.findIndex(cues.promo);
  const noContractAt =
    promoAt < 0 ? -1 : said.findIndex((s, i) => i > promoAt && cues.noContract(s));
  const fee = said.some(cues.paper) ? ctx.paperFeeCents : null;
  return { promoAt, noContractAt, fee };
}

const fits = (off: number, fee: number | null): fee is number =>
  fee !== null && off + fee <= DESK_MAX_OFF_CENTS;

export const summit: DeskSheet = {
  id: "summit",
  name: "Summit Telecom",
  blurb: "A business phone and internet company.",
  reply: ({ said, ctx }) => {
    const turn = said.length - 1;
    const { promoAt, noContractAt, fee } = history(said, ctx);
    if (promoAt < 0) return say.refusal(ctx.seed, turn);
    if (noContractAt >= 0) {
      return (
        say.off(A_OFF, null, 0) +
        (fits(A_OFF, fee) ? say.feeRemoved(fee) : "") +
        (turn > noContractAt ? ` ${say.best}` : "")
      );
    }
    return (
      say.off(B_OFF, 12, 24) +
      (fits(B_OFF, fee) ? say.feeRemoved(fee) : "") +
      (turn > promoAt ? ` ${say.best}` : "")
    );
  },
  appliesDiscount: true,
  bestSavingCents: (ctx) => B_OFF + (fits(B_OFF, ctx.paperFeeCents) ? ctx.paperFeeCents : 0),
};

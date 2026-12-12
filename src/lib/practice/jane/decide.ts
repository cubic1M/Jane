import { MAX_ROUNDS, MIN_LIMITED_PRICE_MONTHS } from "@/config/negotiation";
import type { Option } from "@/lib/case/decisions";
import type { Limits } from "../limits";
import { tierOf, type Offer, type Reading, type Tier } from "./offer";

// What Jane does with a vendor's reply. Code decides, from the offer and the owner's two limits;
// nothing here asks an AI. Pure.
//
//   A  same service, lower price, no new commitment: accepted by Jane only at or below the accept
//      line; above it Jane pushes back while rounds are left, then asks the owner.
//   B  a lower price that needs a new contract: Jane may push back once for the same price without
//      the contract, then it always goes to the owner.
//   C  less or different service, or no lower price: never accepted. Push back while rounds are
//      left, then hand to the owner with what was offered.
//   D  leaving or cancelling: never. Handed to the owner.
//   A refusal climbs a short ladder: the bill's own evidence, then a call (as text), then the owner.

export type Next = "accept" | "ask_owner" | "push_back" | "call" | "hand_off";
export const NEXTS: readonly Next[] = ["accept", "ask_owner", "push_back", "call", "hand_off"];

// What a push-back leans on.
export type Angle = "evidence" | "no_contract" | "lower" | "service";

// How far the case has come, worked out from its diary.
export type Progress = {
  // Replies read so far, this one counted.
  round: number;
  pushedBackNoContract: boolean;
  evidenceUsed: boolean;
  calls: number;
  // The offer of the reply before this one, when Jane pushed back on it.
  lastOffer?: Offer | null;
};

export type DecideContext = {
  currentCents: number;
  limits: Limits;
  progress: Progress;
  // The bill has something to lean on: an expired promotion, a fee, the price before.
  evidenceAvailable: boolean;
};

export type Verdict = {
  next: Next;
  angle: Angle | null;
  tier: Tier | null;
  // All five, each with the rule that ruled it out (chosen one open).
  options: Option[];
  why: string[];
  // Figures and flags only.
  facts: Record<string, number | boolean>;
};

type Situation =
  | "unclear"
  | "refusal_evidence"
  | "refusal_call"
  | "refusal_spent"
  | "tier_d"
  | "tier_c_push"
  | "tier_c_spent"
  | "tier_b_push"
  | "tier_b_ask"
  | "tier_c_stuck"
  | "tier_a_accept"
  | "tier_a_limited"
  | "tier_a_stuck"
  | "tier_a_push"
  | "tier_a_ask";

// For each situation, what ruled each option out; null is the option taken.
const BLOCKS: Record<Situation, Record<Next, string | null>> = {
  unclear: {
    accept: "not_an_offer",
    ask_owner: "not_an_offer",
    push_back: "nothing_to_push",
    call: "not_a_refusal",
    hand_off: null,
  },
  refusal_evidence: {
    accept: "not_an_offer",
    ask_owner: "not_an_offer",
    push_back: null,
    call: "evidence_first",
    hand_off: "rounds_left",
  },
  refusal_call: {
    accept: "not_an_offer",
    ask_owner: "not_an_offer",
    push_back: "evidence_spent",
    call: null,
    hand_off: "rounds_left",
  },
  refusal_spent: {
    accept: "not_an_offer",
    ask_owner: "not_an_offer",
    push_back: "ladder_spent",
    call: "ladder_spent",
    hand_off: null,
  },
  tier_d: {
    accept: "leaving",
    ask_owner: "leaving",
    push_back: "leaving",
    call: "leaving",
    hand_off: null,
  },
  tier_c_push: {
    accept: "less_or_different",
    ask_owner: "less_or_different",
    push_back: null,
    call: "not_a_refusal",
    hand_off: "rounds_left",
  },
  tier_c_spent: {
    accept: "less_or_different",
    ask_owner: "less_or_different",
    push_back: "rounds_spent",
    call: "not_a_refusal",
    hand_off: null,
  },
  tier_b_push: {
    accept: "new_contract",
    ask_owner: "push_back_first",
    push_back: null,
    call: "not_a_refusal",
    hand_off: "owner_decides",
  },
  tier_b_ask: {
    accept: "new_contract",
    ask_owner: null,
    push_back: "pushed_back_once",
    call: "not_a_refusal",
    hand_off: "owner_decides",
  },
  tier_c_stuck: {
    accept: "less_or_different",
    ask_owner: "less_or_different",
    push_back: "vendor_not_moving",
    call: "not_a_refusal",
    hand_off: null,
  },
  tier_a_limited: {
    accept: "price_ends_soon",
    ask_owner: null,
    push_back: "price_ends_soon",
    call: "not_a_refusal",
    hand_off: "owner_decides",
  },
  tier_a_stuck: {
    accept: "above_accept_line",
    ask_owner: null,
    push_back: "vendor_not_moving",
    call: "not_a_refusal",
    hand_off: "owner_decides",
  },
  tier_a_accept: {
    accept: null,
    ask_owner: "within_accept_line",
    push_back: "within_accept_line",
    call: "not_a_refusal",
    hand_off: "offer_fits",
  },
  tier_a_push: {
    accept: "above_accept_line",
    ask_owner: "rounds_left",
    push_back: null,
    call: "not_a_refusal",
    hand_off: "owner_decides",
  },
  tier_a_ask: {
    accept: "above_accept_line",
    ask_owner: null,
    push_back: "rounds_spent",
    call: "not_a_refusal",
    hand_off: "owner_decides",
  },
};

const CHOSEN: Record<Situation, { next: Next; angle: Angle | null; why: string[] }> = {
  unclear: { next: "hand_off", angle: null, why: ["cannot_place_reply"] },
  refusal_evidence: { next: "push_back", angle: "evidence", why: ["refused", "ladder_evidence"] },
  refusal_call: { next: "call", angle: null, why: ["refused", "ladder_call"] },
  refusal_spent: { next: "hand_off", angle: null, why: ["refused", "ladder_spent"] },
  tier_d: { next: "hand_off", angle: null, why: ["leaving_never"] },
  tier_c_push: { next: "push_back", angle: "service", why: ["less_or_different", "rounds_left"] },
  tier_c_spent: { next: "hand_off", angle: null, why: ["less_or_different", "rounds_spent"] },
  tier_b_push: { next: "push_back", angle: "no_contract", why: ["new_contract", "push_back_once"] },
  tier_b_ask: { next: "ask_owner", angle: null, why: ["new_contract", "owner_decides"] },
  tier_c_stuck: { next: "hand_off", angle: null, why: ["less_or_different", "vendor_not_moving"] },
  tier_a_limited: { next: "ask_owner", angle: null, why: ["lower_price", "price_ends_soon"] },
  tier_a_stuck: { next: "ask_owner", angle: null, why: ["above_accept_line", "vendor_not_moving"] },
  tier_a_accept: { next: "accept", angle: null, why: ["lower_price", "within_accept_line"] },
  tier_a_push: { next: "push_back", angle: "lower", why: ["above_accept_line", "rounds_left"] },
  tier_a_ask: { next: "ask_owner", angle: null, why: ["above_accept_line", "rounds_spent"] },
};

// The vendor won't move: it says this is its best or final, or it says again what it said before.
function notMoving(offer: Offer, last: Offer | null | undefined): boolean {
  if (offer.final) return true;
  if (!last) return false;
  const fees = (o: Offer) => o.feesRemoved.reduce((t, f) => t + f.cents, 0);
  return (
    offer.monthlyCents === last.monthlyCents &&
    offer.months === last.months &&
    offer.contractMonths === last.contractMonths &&
    !offer.contractUnknown === !last.contractUnknown &&
    offer.creditCents === last.creditCents &&
    offer.serviceChange === last.serviceChange &&
    offer.leaving === last.leaving &&
    fees(offer) === fees(last)
  );
}

function situationOf(reading: Reading, tier: Tier | null, ctx: DecideContext): Situation {
  const { progress, limits } = ctx;
  const roundsLeft = progress.round < MAX_ROUNDS;
  if (reading.kind === "refusal") {
    if (!roundsLeft) return "refusal_spent";
    if (!progress.evidenceUsed && ctx.evidenceAvailable) return "refusal_evidence";
    return progress.calls === 0 ? "refusal_call" : "refusal_spent";
  }
  if (reading.kind !== "offer" || tier === null) return "unclear";
  switch (tier) {
    case "D":
      return "tier_d";
    case "C":
      if (!roundsLeft) return "tier_c_spent";
      return notMoving(reading.offer, progress.lastOffer) ? "tier_c_stuck" : "tier_c_push";
    case "B":
      return !progress.pushedBackNoContract && roundsLeft ? "tier_b_push" : "tier_b_ask";
    case "A":
      if (reading.offer.monthlyCents <= limits.acceptCents) {
        // A price that ends soon is not a lower price: the owner says yes to that.
        const months = reading.offer.months;
        return months !== null && months < MIN_LIMITED_PRICE_MONTHS
          ? "tier_a_limited"
          : "tier_a_accept";
      }
      if (!roundsLeft) return "tier_a_ask";
      return notMoving(reading.offer, progress.lastOffer) ? "tier_a_stuck" : "tier_a_push";
  }
}

export function decide(reading: Reading, ctx: DecideContext): Verdict {
  const tier = reading.kind === "offer" ? tierOf(reading.offer, ctx.currentCents) : null;
  const situation = situationOf(reading, tier, ctx);
  const blocks = BLOCKS[situation];
  const chosen = CHOSEN[situation];
  const options: Option[] = NEXTS.map((code) => ({
    code,
    open: blocks[code] === null,
    blockedBy: blocks[code],
  }));
  const offer = reading.kind === "offer" ? reading.offer : null;
  return {
    next: chosen.next,
    angle: chosen.angle,
    tier,
    options,
    why: chosen.why,
    facts: {
      currentCents: ctx.currentCents,
      targetCents: ctx.limits.targetCents,
      acceptCents: ctx.limits.acceptCents,
      round: ctx.progress.round,
      maxRounds: MAX_ROUNDS,
      ...(offer
        ? {
            offerMonthlyCents: offer.monthlyCents,
            offerMonths: offer.months ?? 0,
            contractMonths: offer.contractMonths,
            creditCents: offer.creditCents,
            feesRemovedCents: offer.feesRemoved.reduce((t, f) => t + f.cents, 0),
          }
        : {}),
    },
  };
}

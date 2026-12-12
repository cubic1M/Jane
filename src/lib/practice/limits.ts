import { LIMITS } from "@/config/negotiation";

// The owner's two numbers for a practice case, set once before it starts: the target monthly price,
// and the accept line (the highest monthly price Jane may accept without asking). Whole cents. Jane
// never tells the vendor either.

export type Limits = { targetCents: number; acceptCents: number };

export type LimitsCheck = { ok: true; limits: Limits } | { ok: false; why: string };

const dollars = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// `currentCents`: what the bill says the service costs a month now.
export function checkLimits(input: {
  targetCents: unknown;
  acceptCents: unknown;
  currentCents: number;
}): LimitsCheck {
  const { targetCents, acceptCents, currentCents } = input;
  if (!Number.isSafeInteger(targetCents) || !Number.isSafeInteger(acceptCents)) {
    return { ok: false, why: "Enter both prices as dollars and cents." };
  }
  const target = targetCents as number;
  const accept = acceptCents as number;
  if (target <= 0 || accept <= 0) return { ok: false, why: "Both prices must be more than $0." };
  if (target > LIMITS.maxMonthlyCents || accept > LIMITS.maxMonthlyCents) {
    return {
      ok: false,
      why: `A monthly price can't be more than ${dollars(LIMITS.maxMonthlyCents)}.`,
    };
  }
  if (target > accept) {
    return { ok: false, why: "The target price can't be higher than the accept line." };
  }
  if (accept >= currentCents) {
    return {
      ok: false,
      why: `The accept line must be below what the bill charges now (${dollars(currentCents)} a month).`,
    };
  }
  if (target * 100 < currentCents * LIMITS.minTargetPercent) {
    return {
      ok: false,
      why: `A target under ${LIMITS.minTargetPercent}% of today's price (${dollars(currentCents)}) isn't believable.`,
    };
  }
  return { ok: true, limits: { targetCents: target, acceptCents: accept } };
}

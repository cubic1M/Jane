import {
  CARD_CHECK_MODE,
  type CardCheckMode,
  DAYS_PER_YEAR,
  PRICE_INCREASE_MAX_PRIOR_SPREAD,
  CHECK_MONTHS_PER_YEAR,
  CHECK_PAIR_CHARGES,
  CHECK_RECURRING_MAX_GAP_DAYS,
  CHECK_RECURRING_MIN_CHARGES,
  CHECK_RECURRING_MIN_GAP_DAYS,
  CHECK_ROUNDING_CENTS,
  CHECK_SAVING_MAX_YEARS_OF_COST,
  LOW_BALANCE_CUSHION_CENTS,
  TRIAL_MAX_START_CENTS,
  TRIAL_MIN_FULL_CENTS,
} from "@/config/detection";
import { recurringCharges } from "./subscriptions";
import type { Candidate, DetectionInput } from "./types";
import { daysBetween } from "./units";

// Gate 2 of the findings gates: a checker on every Finding card. Each card carries its evidence
// (the transactions it rests on) and a claim; just before the scan stores it, this re-reads the
// claim from the raw transactions. A card whose claim fails is not stored and not shown, and the
// scan writes an ops event (the type, nothing else). Pure.
//
//  - the evidence is real: every transaction the card names is in the person's data, at the same
//    day and amount;
//  - "recurring" cards (a subscription, a price rise, an insurer, a bill, a plan a card covers)
//    rest on at least CHECK_RECURRING_MIN_CHARGES charges a steady interval apart;
//  - "a saving of $X" is no more than a year of what the person pays for that thing;
//  - each type's own claim (a price rose, the trial was small and the next charge full, a charge
//    came after the cancel, the same amount twice, the fees add up, the balance falls under the
//    cushion);
//  - and the card agrees with its page: a subscription, price-rise, bill or insurance card names
//    only a row of the Subscriptions and regular bills page.

export type CardCheck = { ok: true } | { ok: false; reason: string };
const ok: CardCheck = { ok: true };
const fail = (reason: string): CardCheck => ({ ok: false, reason });

type Charge = { id: string; date: string; amountCents: number };

function chargesIn(value: unknown): Charge[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((c): Charge[] => {
    const row = c as Partial<Charge> | null;
    return row && typeof row.id === "string" && typeof row.date === "string"
      ? [{ id: row.id, date: row.date, amountCents: Number(row.amountCents) }]
      : [];
  });
}

// What a card lists as its charges: a stream's, a trial's, a fee's.
const chargesOf = (c: Candidate): Charge[] =>
  chargesIn(c.evidence.charges).length > 0
    ? chargesIn(c.evidence.charges)
    : chargesIn(c.evidence.transactions);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function evidenceIsReal(c: Candidate, input: DetectionInput): CardCheck {
  const byId = new Map(input.transactions.map((t) => [t.id, t]));
  const services = Array.isArray(c.evidence.services)
    ? (c.evidence.services as Candidate["evidence"][])
    : [];
  for (const ch of [...chargesOf(c), ...services.flatMap((s) => chargesIn(s.charges))]) {
    const t = byId.get(ch.id);
    if (!t) return fail(`evidence ${ch.id} is not in the data`);
    if (t.date !== ch.date || t.amountCents !== ch.amountCents) {
      return fail(`evidence ${ch.id} differs from the data`);
    }
  }
  return ok;
}

// At least CHECK_RECURRING_MIN_CHARGES charges, each gap a real interval. A stream whose charges the
// card does not list (Plaid's own stream) has nothing to re-read.
// A yearly plan is seen once in a year of history (src/config/detection/recurring.ts): one charge is
// enough for it, and only for it.
function recurs(charges: readonly Charge[], frequency: unknown = null): CardCheck {
  if (charges.length === 0) return ok;
  if (charges.length < CHECK_RECURRING_MIN_CHARGES && frequency !== "ANNUALLY") {
    return fail(`rests on ${charges.length} charge, not ${CHECK_RECURRING_MIN_CHARGES}`);
  }
  const days = [...new Set(charges.map((c) => c.date))].sort();
  for (let i = 1; i < days.length; i += 1) {
    const gap = daysBetween(days[i - 1]!, days[i]!);
    if (gap < CHECK_RECURRING_MIN_GAP_DAYS || gap > CHECK_RECURRING_MAX_GAP_DAYS) {
      return fail(`charges ${gap} days apart do not make a schedule`);
    }
  }
  return ok;
}

// A saving of a year is no more than CHECK_SAVING_MAX_YEARS_OF_COST years of the cost.
function savingWithin(saving: number | null, costCents: number | null): CardCheck {
  if (saving === null) return ok;
  if (saving < 0) return fail("a negative saving");
  if (costCents === null) return ok;
  return saving <= costCents * CHECK_SAVING_MAX_YEARS_OF_COST + CHECK_ROUNDING_CENTS
    ? ok
    : fail(`saves ${saving} against a cost of ${costCents} a year`);
}

// What a year of these charges costs at most, from the charges themselves and not from the card's
// own frequency: the dearest charge at the pace of the closest two (a monthly plan's closest gap is
// 28 days, so 14 a year against its 12). One charge is a yearly one. The card's own annualCostCents
// is not trusted as the ceiling either: it moves with the saving.
function yearOfCharges(charges: readonly Charge[]): number | null {
  if (charges.length === 0) return null;
  const days = [...new Set(charges.map((c) => c.date))].sort();
  const gaps = days.slice(1).map((d, i) => daysBetween(days[i]!, d));
  const closest = gaps.length > 0 ? Math.max(Math.min(...gaps), 1) : null;
  const perYear = closest === null ? 1 : Math.ceil(DAYS_PER_YEAR / closest);
  return Math.max(...charges.map((c) => c.amountCents)) * perYear;
}

// The page's rows by key, each key with every row that has it: two bank streams of one merchant at
// two prices share a key (held-deploy 6a3d7e2), so a card is matched to its own stream's row.
type PageRow = { annualCostCents: number; lastAmountCents: number };
type PageRows = ReadonlyMap<string, readonly PageRow[]>;

// The row of the card's own stream: the one at its price, else the one at its yearly cost; with one row
// under the key, that one; with several and none of them its own, none (the key's existence is all
// that can be said).
function rowOf(c: Candidate, rows: PageRows): PageRow | undefined {
  const key = pageKeyOf(c);
  const list = key === null ? undefined : rows.get(key);
  if (!list) return undefined;
  const last = num(c.evidence.lastAmountCents);
  const own = num(c.evidence.annualCostCents);
  const sameCost = (r: PageRow) =>
    own !== null && Math.abs(r.annualCostCents - own) <= CHECK_ROUNDING_CENTS;
  return (
    // At its price AND its yearly cost (a monthly and a yearly plan can share a last charge), then
    // either alone.
    list.find((r) => last !== null && r.lastAmountCents === last && sameCost(r)) ??
    list.find((r) => last !== null && r.lastAmountCents === last) ??
    list.find(sameCost) ??
    (list.length === 1 ? list[0] : undefined)
  );
}

// The yearly cost a stream card is held to: the page row's own (one source for "charges a year", the
// recurring rule's frequency maths: a 15-day plan is every two weeks, 26 a year, on the page and on the
// card), and only when the card names no row, the pace of the charges themselves. A card that agrees
// with its page is never held back for rounding.
function ceilingOf(c: Candidate, charges: readonly Charge[], rows: () => PageRows): number | null {
  const key = pageKeyOf(c);
  const list = key === null ? undefined : rows().get(key);
  // Several streams under the key and none matched: the dearest of them is the most the card may cost.
  const page =
    (list && rowOf(c, rows())?.annualCostCents) ||
    (list && list.length > 1 ? Math.max(...list.map((r) => r.annualCostCents)) : undefined);
  return page ?? yearOfCharges(charges) ?? num(c.evidence.annualCostCents);
}

const sum = (cs: readonly Charge[]) => cs.reduce((s, c) => s + c.amountCents, 0);

function claimOf(c: Candidate, input: DetectionInput, rows: () => PageRows): CardCheck {
  const e = c.evidence;
  const charges = chargesOf(c);
  const saving = c.annualSavingsCents;
  switch (c.type) {
    case "subscription_review":
    case "insurance_reshop":
    case "covered_by_card":
    case "bill_negotiation": {
      const r = recurs(charges, e.frequency);
      return r.ok ? savingWithin(saving, ceilingOf(c, charges, rows)) : r;
    }
    case "duplicate_subscription": {
      const services = Array.isArray(e.services) ? (e.services as Candidate["evidence"][]) : [];
      for (const s of services) {
        const r = recurs(chargesIn(s.charges), s.frequency);
        if (!r.ok) return r;
      }
      const costs = services
        .map((s) => yearOfCharges(chargesIn(s.charges)) ?? num(s.annualCostCents))
        .filter((n) => n !== null);
      return savingWithin(saving, costs.length > 0 ? Math.min(...costs) : null);
    }
    case "price_increase": {
      const r = recurs(charges, e.frequency);
      if (!r.ok) return r;
      // Both figures re-read from the ordered charges, as the rule works them: the last charge is the
      // one the card names, and the steady price before it is the average of the charges ahead of
      // the run at the latest price (the last few, all near it).
      const ordered = [...charges].sort((a, b) => a.date.localeCompare(b.date));
      const amounts = ordered.map((x) => x.amountCents);
      const latest = amounts[amounts.length - 1];
      const [claimedLast, claimedPrior] = [num(e.lastAmountCents), num(e.priorAverageCents)];
      if (latest === undefined || claimedLast !== latest || claimedPrior === null) {
        return fail("the last charge is not the one named");
      }
      let since = 1;
      while (
        since < amounts.length &&
        Math.abs(amounts[amounts.length - 1 - since]! - latest) <=
          latest * PRICE_INCREASE_MAX_PRIOR_SPREAD
      ) {
        since += 1;
      }
      const before = amounts.slice(0, amounts.length - since);
      if (before.length === 0) return fail("no steady price before the last one");
      const prior = Math.round(before.reduce((n, a) => n + a, 0) / before.length);
      if (Math.abs(prior - claimedPrior) > 1 || prior >= latest) {
        return fail("the steady price before is not the one named");
      }
      return savingWithin(saving, ceilingOf(c, charges, rows));
    }
    case "trial_conversion": {
      const [start, full] = charges;
      if (charges.length !== CHECK_PAIR_CHARGES || !start || !full)
        return fail("a trial rests on two charges");
      if (start.amountCents > TRIAL_MAX_START_CENTS || full.amountCents < TRIAL_MIN_FULL_CENTS) {
        return fail("the first charge is not small and the next full");
      }
      return saving === full.amountCents && num(e.refundCents) === full.amountCents
        ? ok
        : fail("the refund is not the full charge");
    }
    case "charge_after_cancel": {
      const cancelled = typeof e.cancelledOn === "string" ? e.cancelledOn : null;
      if (!cancelled || charges.length === 0) return fail("no cancel date or no charge");
      if (charges.some((ch) => ch.date <= cancelled))
        return fail("a charge from before the cancel");
      return saving === sum(charges) ? ok : fail("the refund is not the charges' sum");
    }
    case "duplicate_charge": {
      const [a, b] = charges;
      if (
        charges.length !== CHECK_PAIR_CHARGES ||
        !a ||
        !b ||
        a.id === b.id ||
        a.amountCents !== b.amountCents
      ) {
        return fail("two charges of one amount");
      }
      return saving === b.amountCents ? ok : fail("the refund is not the second charge");
    }
    case "bank_fees":
    case "card_interest": {
      if (charges.length === 0) return fail("no fee or interest line");
      const total = num(e.totalCents);
      if (total === null || Math.abs(sum(charges) - total) > CHECK_ROUNDING_CENTS) {
        return fail("the total is not the lines' sum");
      }
      // A year's pace of the total: at most twelve times it (a month's data).
      return saving === null ||
        (saving >= 0 &&
          (c.type === "card_interest" || saving <= sum(charges) * CHECK_MONTHS_PER_YEAR))
        ? ok
        : fail("saves more than a year's pace of what was paid");
    }
    case "idle_cash": {
      const [excess, balance] = [num(e.excessCents), num(e.totalBalanceCents)];
      if (excess === null || balance === null || excess <= 0 || excess > balance) {
        return fail("the extra cash is more than the balance");
      }
      return saving === null || (saving >= 0 && saving <= excess)
        ? ok
        : fail("earns more than the cash");
    }
    case "low_balance_risk": {
      const lowest = num(e.lowestCents);
      const cushion = num(e.cushionCents) ?? LOW_BALANCE_CUSHION_CENTS;
      if (!input.accounts.some((a) => a.id === e.accountId)) return fail("no such account");
      return lowest !== null && lowest < cushion
        ? ok
        : fail("the balance does not fall under the cushion");
    }
  }
}

// The key of the page row a stream card names ("merchant:netflix", or the plan's inside a covered card's).
export const pageKeyOf = (c: Candidate): string | null => {
  switch (c.type) {
    case "subscription_review":
    case "price_increase":
    case "bill_negotiation":
    case "insurance_reshop":
      return c.key;
    case "covered_by_card":
      return c.key.replace(/^card:[^:]*:/, "");
    default:
      return null;
  }
};

// Whether the card names a row of the Subscriptions and regular bills page (founder 11-28 and 11-30:
// one source of truth for "this charge recurs").
function agreesWithPage(c: Candidate, rows: () => PageRows): CardCheck {
  const key = pageKeyOf(c);
  if (key === null) return ok;
  if (!rows().has(key)) return fail(`${key} is not on the Subscriptions page`);
  // The card's own yearly cost is its stream's on the page, to the cent the rounding allows (when
  // several streams share the key and none is its own, only that the key is listed can be said).
  const page = rowOf(c, rows())?.annualCostCents;
  const own = num(c.evidence.annualCostCents);
  return own === null || page === undefined || Math.abs(own - page) <= CHECK_ROUNDING_CENTS
    ? ok
    : fail(`${key} costs ${own} a year on the card and ${page} on the page`);
}

export function checkCandidate(
  c: Candidate,
  input: DetectionInput,
  rows: () => PageRows,
): CardCheck {
  const real = evidenceIsReal(c, input);
  if (!real.ok) return real;
  const claim = claimOf(c, input, rows);
  return claim.ok ? agreesWithPage(c, rows) : claim;
}

// The cards that pass, and the ones that do not with why (the scan writes the ops events).
// In "report" mode (CARD_CHECK_MODE, the manager's decision after the checker hid three true cards)
// every card is kept and the failures are only reported; in "hold" mode a failed card is dropped.
export function checkCandidates(
  input: DetectionInput,
  candidates: readonly Candidate[],
  mode: CardCheckMode = CARD_CHECK_MODE,
): { kept: Candidate[]; dropped: { candidate: Candidate; reason: string }[] } {
  let keys: PageRows | null = null;
  const rows = () => {
    if (keys) return keys;
    const by = new Map<string, PageRow[]>();
    for (const r of recurringCharges(input)) {
      by.set(r.key, [
        ...(by.get(r.key) ?? []),
        { annualCostCents: r.annualCostCents, lastAmountCents: r.lastAmountCents },
      ]);
    }
    return (keys = by);
  };
  const kept: Candidate[] = [];
  const dropped: { candidate: Candidate; reason: string }[] = [];
  for (const candidate of candidates) {
    const result = checkCandidate(candidate, input, rows);
    if (result.ok || mode === "report") kept.push(candidate);
    if (!result.ok) dropped.push({ candidate, reason: result.reason });
  }
  return { kept, dropped };
}

import { SPENDING_DETECTOR_RATES as S } from "@/config/detectors-spending";
import { categoryOf } from "@/categorize/taxonomy";
import { plural } from "@/lib/plural";
import {
  DUPLICATE_CHARGE_MAX_PERCENT,
  DUPLICATE_CHARGE_WINDOW_DAYS,
  LARGE_CHARGE_MEDIAN_MULTIPLE,
  LARGE_CHARGE_MIN_CENTS,
  REFUND_MAX_AGE_DAYS,
} from "@/config/detection";
import { duplicatePairs } from "@/detection/rules/duplicate-charge";
import { merchantOf } from "@/detection/streams";
import { cheaperPhonePlan } from "./cover-facts";
import type { DetectionInput } from "@/detection/types";
import { formatCents } from "@/lib/money";
import type { ProfileInput, ProfileTx } from "@/profile/build";
import { billsAheadFor, recurringRowFor } from "./recurring-source";
import { type Confidence, type Detector, suggestion } from "./contract";
import {
  evidence,
  cashKnown,
  liquidCents,
  listOf,
  nameOf,
  nice,
  outCents,
  tx,
  weakest,
  headlineOf,
  reportsWorth,
  clip,
} from "./helpers";

// Detectors for spending, bills and cash (spec step 263): duplicate subscriptions, price
// rises, bills worth negotiating, the same charge twice, a trial that turned into a
// charge, a balance too low for the month's bills, and a category running over. Pure; see
// ./contract.ts. The older ones for subscriptions, fees, idle cash and the emergency fund
// are in ./money.ts.

type Series = { description: string; pfc: string | null; txs: ProfileTx[] };

// The middle gap, in days, between a series' charges on different days (0 with fewer than two).
function medianGapDays(dates: string[]): number {
  const days = [...new Set(dates)].sort().map((d) => Date.parse(`${d}T00:00:00Z`) / 86_400_000);
  const gaps = days.slice(1).map((d, i) => d - days[i]!);
  if (gaps.length === 0) return 0;
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

// Charges that repeat: the same description in at least `regularMonthsMin` months.
export function regular(data: ProfileInput): Series[] {
  const by = new Map<string, ProfileTx[]>();
  for (const t of tx(data, (x) => x.amountCents > 0)) {
    by.set(t.description, [...(by.get(t.description) ?? []), t]);
  }
  return (
    [...by.entries()]
      .filter(([, list]) => new Set(list.map((t) => t.date.slice(0, 7))).size >= S.regularMonthsMin)
      // A monthly bill, not a quarterly one: charges in three separate months can be January,
      // April and July. The usual gap between charges must be about a month.
      .filter(([, list]) => medianGapDays(list.map((t) => t.date)) <= 45)
      .map(([description, list]) => ({
        description,
        pfc: list[0].pfc,
        txs: [...list].sort((a, b) => a.date.localeCompare(b.date)),
      }))
  );
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};
const last = (s: Series) => s.txs[s.txs.length - 1].amountCents;

// The charges themselves, on the transactions page: the alerts list never showed them (debugger
// 11-18: "See the charges" on a doubled Target charge opened "Alerts: none new").
const chargesHref = (description: string, days?: { from: string; to: string }) =>
  `/transactions?q=${encodeURIComponent(description)}${days ? `&from=${days.from}&to=${days.to}` : ""}`;

const duplicateSubscription: Detector = {
  capability: "subscriptions",
  topic: "duplicate_subscription",
  covers: ["subscriptions"],
  needs: [],
  detect({ profile, data }) {
    const dupCats: readonly string[] = S.duplicateCategories;
    const byCat = new Map<string, Series[]>();
    let dropped = 0;
    for (const s of regular(data)) {
      // Only what the Subscriptions page lists as a subscription (founder 11-28).
      if (!recurringRowFor(data, s.txs[s.txs.length - 1]!, true)) {
        if (s.pfc && dupCats.includes(s.pfc)) dropped += 1;
        continue;
      }
      if (s.pfc && dupCats.includes(s.pfc)) byCat.set(s.pfc, [...(byCat.get(s.pfc) ?? []), s]);
    }
    const groups = [...byCat.values()].filter((g) => g.length >= 2);
    if (groups.length === 0) return null;
    // Drop the cheapest of each group: the one you'd least miss, a conservative saving.
    const cheapest = groups.map((g) => g.sort((a, b) => last(a) - last(b))[0]);
    // What the report's findings say when it has them: each group at its own frequency, a yearly
    // plan once a year, not twelve times (gate B).
    // Not when a series was left out: the report's sum may include it (CodeRabbit).
    const worth =
      (dropped === 0 ? reportsWorth(data, "duplicate_subscription") : null) ??
      cheapest.reduce((s, c) => s + last(c) * 12, 0);
    // Named as the subscriptions list names them ("Spotify", not the statement's "Spotify Usa").
    const names = groups.flat().map((s) => {
      const t = s.txs[s.txs.length - 1]!;
      return (
        merchantOf({ merchantName: t.merchantName ?? null, description: t.description })?.name ??
        s.description
      );
    });
    const charges = groups.flat().reduce((n, s) => n + s.txs.length, 0);
    return suggestion("subscriptions", "duplicate_subscription", {
      title: "You pay for more than one of the same kind of service: keep the one you use",
      headline: headlineOf("Drop an overlapping subscription", worth, "saves"),
      short: clip(
        `You pay for ${listOf(names)}: dropping the cheapest of each kind saves ${formatCents(worth)} a year.`,
      ),
      worthCents: worth,
      worthKind: "saves",
      confidence: evidence(
        "seen",
        profile.months,
        charges,
        "charges from overlapping subscriptions",
      ),
      urgency: "later",
      why: `You pay for ${listOf(names)} every month. Dropping the cheapest of each kind saves about ${formatCents(worth)} a year.`,
      action: { label: "Review subscriptions", href: "/subscriptions" },
      // The cheapest of each kind stops being charged.
      watch: {
        kind: "charge_stops",
        payees: cheapest.map((c) => ({
          description: c.description,
          amountCents: last(c),
          perYear: 12,
        })),
      },
    });
  },
};

const priceIncrease: Detector = {
  capability: "subscriptions",
  topic: "price_increase",
  covers: [],
  needs: [],
  detect({ profile, data }) {
    const seen = regular(data).filter((s) => s.txs.length >= S.priceRiseMinCharges);
    // Only a charge the Subscriptions and regular bills page lists (founder 11-28).
    const listed = seen.filter(
      (s) => recurringRowFor(data, s.txs[s.txs.length - 1]!, false) !== null,
    );
    const rises = listed
      .filter((s) => !s.txs.some((t) => S.priceRiseNot.includes(t.pfc ?? "")))
      .flatMap((s) => {
        const earlier = s.txs.slice(0, -1).map((t) => t.amountCents);
        const before = median(earlier);
        const now = last(s);
        // A fixed price: most earlier charges were the same. A bill that moves every month
        // (a utility, a processor's fees) is not a price rise.
        const fixed =
          earlier.filter((a) => a === before).length / earlier.length >= S.fixedPriceShare;
        return fixed &&
          before > 0 &&
          now >= before * (1 + S.priceRiseShare) &&
          now - before >= S.priceRiseMinCents
          ? [{ s, before, now }]
          : [];
      });
    if (rises.length === 0) return null;
    // The report's figure when it has one: the rise against the earlier average, as often as the
    // charge comes (gate B).
    // Not when a series was left out: the report's sum may include it (CodeRabbit).
    const worth =
      (listed.length === seen.length ? reportsWorth(data, "price_increase") : null) ??
      rises.reduce((n, r) => n + (r.now - r.before) * 12, 0);
    const top = rises.sort((a, b) => b.now - b.before - (a.now - a.before))[0];
    return suggestion("subscriptions", "price_increase", {
      title: "A charge went up: check it, and ask for the old price or switch",
      headline: headlineOf("Push back on a price rise", worth, "saves"),
      short: clip(
        `${nice(top.s.description)} went from ${formatCents(top.before)} to ${formatCents(top.now)} a month.`,
      ),
      worthCents: worth,
      worthKind: "saves",
      confidence: evidence(
        "seen",
        profile.months,
        rises.reduce((n, r) => n + r.s.txs.length - 1, 0),
        "charges at the old price",
      ),
      urgency: "soon",
      why: `${nice(top.s.description)} went from ${formatCents(top.before)} to ${formatCents(top.now)} a month${rises.length > 1 ? `, and ${rises.length - 1} more went up` : ""}: ${formatCents(worth)} more a year.`,
      action: { label: "See what changed", href: chargesHref(top.s.description) },
      // The charge comes in below its new price again (the old price back, or a cheaper plan).
      watch: {
        kind: "bill_drops",
        payees: rises.map((r) => ({
          description: r.s.description,
          beforeCents: r.now,
          perYear: 12,
        })),
      },
    });
  },
};

const INTERNET = "RENT_AND_UTILITIES_INTERNET_AND_CABLE";
const PHONE = "RENT_AND_UTILITIES_TELEPHONE";

const billNegotiation: Detector = {
  capability: "cost",
  topic: "bill_negotiation",
  covers: [],
  needs: [],
  detect({ profile, data }) {
    // A phone bill a carrier's cheaper plan is under is the plan card's to say (./cover-facts.ts).
    const plan = cheaperPhonePlan(data);
    const bills = regular(data)
      .filter(
        (s) =>
          (s.pfc === INTERNET && last(s) >= S.internetBillMinCents) ||
          (s.pfc === PHONE &&
            last(s) >= S.phoneBillMinCents &&
            !(plan && s.description === plan.latest.description)),
      )
      .map((s) => ({ s, yearly: last(s) * 12 }))
      // Biggest first, ties by name: two bills of one size must not swap places between loads.
      .sort((a, b) => b.yearly - a.yearly || a.s.description.localeCompare(b.s.description));
    if (bills.length === 0) return null;
    const yearly = bills.reduce((n, b) => n + b.yearly, 0);
    // The report's figure when it has one: each phone or internet bill above its typical price
    // (gate B: $576 on the report against this detector's share of the whole bill, $343). Not a
    // medical bill checked against a plan, a bill_negotiation finding too (debug 2, 11-22: the demo
    // person's "save $1,240" counted an imaging center's $160 beside Comcast's and Verizon's $540).
    const asks = (data.findings ?? [])
      .flatMap((f) =>
        f.type === "bill_negotiation" && f.bill && f.annualSavingsCents !== null
          ? [{ ...f.bill, yearlyCents: f.annualSavingsCents }]
          : [],
      )
      .sort((a, b) => b.yearlyCents - a.yearlyCents || a.merchant.localeCompare(b.merchant));
    const worth =
      asks.length > 0
        ? asks.reduce((n, a) => n + a.yearlyCents, 0)
        : Math.round(yearly * S.negotiationShare);
    return suggestion("cost", "bill_negotiation", {
      // Worth asking, never "too high": the checkup may call the same bill a typical price
      // (manager decision 10-30).
      title: "Worth asking for a lower rate on your internet or phone bill",
      headline: headlineOf("Ask for a lower bill rate", worth, "saves"),
      short: clip(
        `You pay ${formatCents(yearly)} a year on ${bills.map((b) => nice(b.s.description)).join(" and ")}.`,
      ),
      worthCents: worth,
      worthKind: "saves",
      confidence: evidence(
        "seen",
        profile.months,
        bills.reduce((n, b) => n + b.s.txs.length, 0),
        "bill payments",
      ),
      urgency: "later",
      // How the figure is worked out, shown on the page the card opens too (/bills).
      why:
        asks.length > 0
          ? `${asks.map((a) => `${nice(a.merchant)} is ${formatCents(a.monthlyCents)} a month, ${formatCents(a.monthlyCents - a.typicalHighCents)} above the typical top of ${formatCents(a.typicalHighCents)}`).join("; ")}. Brought down to the typical price, that's ${formatCents(worth)} a year.`
          : `You pay ${bills.map((b) => `${nice(b.s.description)} ${formatCents(last(b.s))} a month`).join(" and ")}, ${formatCents(yearly)} a year. Even at a typical price it's still worth asking: people who ask usually get about ${Math.round(S.negotiationShare * 100)}% off, about ${formatCents(worth)} a year.`,
      action: { label: "See your bills", href: "/bills" },
      watch: {
        kind: "bill_drops",
        payees: bills.map((b) => ({
          description: b.s.description,
          beforeCents: last(b.s),
          perYear: 12,
        })),
      },
    });
  },
};

const DAY_MS = 86_400_000;

// A confidence no surer than what the accuracy bench shows this kind of suggestion earns.
const capped = (c: Confidence, max: number): Confidence => ({
  ...c,
  percent: Math.min(c.percent, max),
});

// The person's transactions as the finding rules read them; a row's id is its index.
function asDetectionInput(data: ProfileInput): DetectionInput {
  return {
    asOf: data.today,
    accounts: [],
    recurringStreams: [],
    transactions: data.transactions.map((t, i) => ({
      id: String(i),
      accountId: t.accountId,
      plaidTransactionId: null,
      date: t.date,
      amountCents: t.amountCents,
      description: t.description,
      merchantName: null,
      pfcPrimary: t.pfc ? (categoryOf(t.pfc)?.primary ?? null) : null,
      pfcDetailed: t.pfc,
      categorySource: null,
      ...(t.uploadedOn ? { uploadedOn: t.uploadedOn } : {}),
    })),
  };
}

const duplicateCharge: Detector = {
  capability: "cost",
  topic: "duplicate_charge",
  covers: [],
  needs: [],
  detect({ profile, data }) {
    // The double-charge finding's own definition (src/detection/rules/duplicate-charge.ts): the
    // same amount at the same merchant on one account within a day, not where repeats are
    // normal (food, transport, money moving), not already refunded, and recent enough to
    // dispute. Its own looser rule called a refunded double, or two lunches, a double charge
    // (accuracy bench: right 14 times in 28).
    const pairs = duplicatePairs(asDetectionInput(data)).filter(
      ({ second }) =>
        (Date.parse(data.today) - Date.parse(second.date)) / DAY_MS <= REFUND_MAX_AGE_DAYS,
    );
    const doubles = pairs.map(({ second }) => data.transactions[Number(second.id)]);
    if (doubles.length === 0) return null;
    const total = outCents(doubles);
    return suggestion("cost", "duplicate_charge", {
      title: "You may have been charged twice: ask for one back",
      headline: headlineOf("Claim back a double charge", total, "earns", true),
      short: clip(
        `${doubles.map((d) => `${nameOf(d)} ${formatCents(d.amountCents)}`).join(", ")} was charged twice.`,
      ),
      worthCents: total,
      worthKind: "earns",
      confidence: capped(
        evidence("seen", profile.months, doubles.length, "identical charges within a day"),
        DUPLICATE_CHARGE_MAX_PERCENT,
      ),
      urgency: "now",
      why: `${doubles.map((d) => `${nameOf(d)} ${formatCents(d.amountCents)}`).join(", ")} appeared twice within ${DUPLICATE_CHARGE_WINDOW_DAYS === 1 ? "a day" : `${DUPLICATE_CHARGE_WINDOW_DAYS} days`}.`,
      action: {
        label: "See the charges",
        href: chargesHref(doubles[0].description, {
          from: pairs[0].first.date,
          to: pairs[0].second.date,
        }),
      },
      watch: {
        kind: "refund",
        payees: doubles.map((d) => ({ description: d.description, amountCents: d.amountCents })),
      },
    });
  },
};

const trialConversion: Detector = {
  capability: "subscriptions",
  topic: "trial_conversion",
  covers: [],
  needs: [],
  detect({ profile, data }) {
    const by = new Map<string, ProfileTx[]>();
    // Only what could be cancelled: a first small move to savings, rent or a tax payment isn't a trial
    // (debugger 11-04: "Online Transfer To Savings now costs you $23,258.40 a year").
    const canBeATrial = (pfc: string | null) => {
      const primary = pfc ? categoryOf(pfc)?.primary : null;
      return !primary || !S.trialNeverPrimaries.includes(primary);
    };
    for (const t of tx(data, (x) => x.amountCents > 0 && canBeATrial(x.pfc))) {
      by.set(t.description, [...(by.get(t.description) ?? []), t]);
    }
    const counted = new Set<object>();
    const converted = [...by.entries()].flatMap(([description, list]) => {
      const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
      const trial = sorted.find((t) => t.amountCents <= S.trialMaxCents);
      const after = trial
        ? sorted.filter((t) => t.date > trial.date && t.amountCents >= S.trialConvertedMinCents)
        : [];
      if (!trial || after.length < S.trialMinPaidCharges) return [];
      // Only a charge the Subscriptions and regular bills page lists (an everyday shop's only as a
      // subscription): it recurs at a cadence the
      // recurring rule accepted (founder 11-28: two coffees a year apart were "a trial now
      // billing you"). The yearly figure is that page's own, at the charge's own cadence.
      const lastPaid = after[after.length - 1]!;
      const primary = lastPaid.pfc ? categoryOf(lastPaid.pfc)?.primary : null;
      const everyday =
        (primary && S.everydayPrimaries.includes(primary)) ||
        S.everydayDetailed.includes(lastPaid.pfc ?? "");
      const row = recurringRowFor(data, lastPaid, everyday);
      // Each page row once, whatever the number of statement lines that name it.
      if (!row || counted.has(row)) return [];
      counted.add(row);
      return [
        {
          description,
          price: row.lastAmountCents,
          n: after.length,
          yearlyCents: row.annualCostCents,
        },
      ];
    });
    if (converted.length === 0) return null;
    // The report's figure when it has one: the charge to ask back, once (gate B: $13.99 on the
    // report, "$168 a year" here).
    // Not the report's figure: its trial finding is a once-charge for any merchant with a small
    // first charge, so it can include a merchant this card does not name (CodeRabbit, founder
    // 11-28). The figure is the named charges' own, at their cadence.
    const worth = converted.reduce((s, c) => s + c.yearlyCents, 0);
    const yearly = true;
    const total = `${formatCents(worth)}${yearly ? " a year" : ""}`;
    return suggestion("subscriptions", "trial_conversion", {
      title: "A free trial turned into a paid subscription: check it is one you want",
      headline: headlineOf("Check a trial now billing you", worth, "saves", !yearly),
      short: clip(
        `${converted.map((c) => nice(c.description)).join(", ")} now costs you ${total}.`,
      ),
      worthCents: worth,
      worthKind: "saves",
      confidence: evidence(
        "seen",
        profile.months,
        converted.reduce((s, c) => s + c.n, 0),
        "charges after a trial",
      ),
      urgency: "soon",
      // The total only when there's more than one: one conversion's total is its price, already
      // said (debug 3, 11-19: "now costs $120.00 (…): $120.00.").
      why: `${converted.map((c) => `${nice(c.description)} started with a small trial charge and now costs ${formatCents(c.price)}`).join("; ")}${converted.length > 1 ? `: ${total} in all` : ""}.`,
      action: { label: "Review subscriptions", href: "/subscriptions" },
      watch: {
        kind: "charge_stops",
        payees: converted.map((c) => ({
          description: c.description,
          amountCents: c.price,
          perYear: Math.max(1, Math.round(c.yearlyCents / c.price)),
        })),
      },
    });
  },
};

const lowBalance: Detector = {
  capability: "safe_to_spend",
  topic: "low_balance",
  covers: ["tight_money"],
  needs: [],
  detect({ profile, data }) {
    // Cash in checking and savings: what could pay the month's bills. Unknown is not low.
    if (!cashKnown(data)) return null;
    // An account with no balance on file isn't an empty one: the total would be partial, and so
    // the shortfall against the month's bills.
    if (data.accounts.some((a) => a.type === "depository" && a.balanceKnown === false)) return null;
    const checking = liquidCents(data);
    // The bills of the next month, exactly as Coming up (/bills) lists them: the same function over the same
    // days (today up to the same day next month), so a weekly bill counts as many times as it falls in the
    // month, a monthly one once, and the two pages always say one figure.
    const ahead = billsAheadFor(data);
    // A person whose only regular payments are to their own card has no bills of their own to run short of
    // (a card payment is not a bill of its own); beside real bills it counts, as Coming up lists it.
    const hasBills = ahead.hasOwnBills && ahead.cents > 0;
    const monthly = hasBills ? ahead.cents : 0;
    // A balance below zero is a fact worth the card with no bills ahead at all (a new account, bills the data
    // cannot see): it is under what any bill would need.
    if (hasBills ? checking >= monthly * S.lowBalanceShare : checking >= 0) return null;
    const fees = outCents(
      tx(
        data,
        (t) => t.pfc === "BANK_FEES_OVERDRAFT_FEES" || t.pfc === "BANK_FEES_INSUFFICIENT_FUNDS",
      ),
    );
    const shortBy = Math.max(fees, monthly - checking);
    // Cash as weeks of the regular bills, a fact: "about 1 week", or "under a week" at less than one.
    const weeks = hasBills ? Math.floor((Math.max(0, checking) / monthly) * S.weeksPerMonth) : 0;
    const covers =
      checking < 0
        ? `You're ${formatCents(-checking)} overdrawn`
        : weeks < 1
          ? "Your cash covers under a week of your regular bills"
          : `Your cash covers about ${plural(weeks, "week")} of your regular bills`;
    // The fact in full, as the title says it and the reason begins.
    const fact = !hasBills
      ? `${covers}, and no regular bills of your own are expected in the next month`
      : checking < 0
        ? `${covers}, against about ${formatCents(monthly)} a month in regular bills`
        : `${covers}: ${formatCents(checking)} against about ${formatCents(monthly)} a month`;
    return suggestion("safe_to_spend", "low_balance", {
      title: fact,
      // The fact is on the card's face (a headline is eight words and the card shows nothing else): the weeks
      // in words, the figures in the title and the reason.
      headline:
        checking < 0
          ? "Note your account is overdrawn"
          : weeks < 1
            ? "Note cash covers under a week of bills"
            : `Note cash covers about ${plural(weeks, "week")} of bills`,
      factOnly: true,
      short: !hasBills
        ? `You're ${formatCents(-checking)} overdrawn.`
        : `${checking < 0 ? `You're ${formatCents(-checking)} overdrawn, with` : `You hold ${formatCents(checking)} against`} about ${formatCents(monthly)} a month in bills.`,
      worthCents: shortBy,
      worthKind: "risk",
      confidence: hasBills
        ? evidence("seen", profile.months, ahead.payees, "regular bills")
        : evidence("seen", profile.months, 1, "balance below zero"),
      // Under half a month of bills in cash is urgent, and ranks by what's short (risk is
      // otherwise a fraction of its dollars).
      urgency: checking < monthly * S.lowCashUrgentShare ? "now" : "soon",
      ...(checking < monthly * S.lowCashUrgentShare
        ? { rankCents: Math.round((monthly - checking) * S.lowCashRank) }
        : {}),
      // The fact first, in full: the card's face carries only its headline.
      why: `${fact}${fees ? `; overdraft fees have cost you ${formatCents(fees)}` : ""}. The Coming up page lists the bills expected in the next month and the lowest point your balance reaches.`,
      action: { label: "See your bills ahead", href: "/bills" },
    });
  },
};

const budgetOverrun: Detector = {
  capability: "spending",
  topic: "budget_overrun",
  covers: [],
  needs: [],
  detect({ profile, data }) {
    const excluded: readonly string[] = S.budgetExcludedPrefixes;
    const month = (d: string) => d.slice(0, 7);
    const monthOf = (offset: number) => {
      const [y, m] = data.today.slice(0, 7).split("-").map(Number);
      const d = new Date(Date.UTC(y, m - 1 - offset, 1));
      return d.toISOString().slice(0, 7);
    };
    const lastMonth = monthOf(1);
    const prior = [monthOf(2), monthOf(3), monthOf(4)];
    const totals = new Map<string, Map<string, number>>();
    const charges = tx(data, (x) => x.amountCents > 0 && x.pfc !== null).filter((t) => {
      const m = month(t.date);
      return !excluded.some((p) => t.pfc!.startsWith(p)) && (m === lastMonth || prior.includes(m));
    });
    const groupOf = (t: ProfileTx) => categoryOf(t.pfc!)?.primary ?? t.pfc!;
    // A one-off big purchase (a laptop, a flight) isn't a month running over: it's left out
    // (messy-bank QA: one $1,899.99 purchase said "set a budget for general merchandise").
    const medians = new Map<string, number>();
    for (const group of new Set(charges.map(groupOf))) {
      const amounts = charges
        .filter((t) => groupOf(t) === group)
        .map((t) => t.amountCents)
        .sort((a, b) => a - b);
      medians.set(group, amounts[Math.floor(amounts.length / 2)]);
    }
    const oneOff = (t: ProfileTx) =>
      t.amountCents >= LARGE_CHARGE_MIN_CENTS &&
      t.amountCents >= (medians.get(groupOf(t)) ?? 0) * LARGE_CHARGE_MEDIAN_MULTIPLE;
    for (const t of charges) {
      if (oneOff(t)) continue;
      const group = groupOf(t);
      const m = month(t.date);
      const cat = totals.get(group) ?? new Map<string, number>();
      cat.set(m, (cat.get(m) ?? 0) + t.amountCents);
      totals.set(group, cat);
    }
    // Only months the data covers from their first day count toward "usual".
    const firstDay = data.transactions.reduce(
      (min, t) => (t.date < min ? t.date : min),
      data.today,
    );
    const full = prior.filter((m) => `${m}-01` >= firstDay);
    if (full.length < S.budgetOverrunMinMonths) return null;
    const over = [...totals.entries()]
      .map(([group, cat]) => {
        const avg = full.reduce((s, m) => s + (cat.get(m) ?? 0), 0) / full.length;
        const now = cat.get(lastMonth) ?? 0;
        return { group, avg, now, extra: now - avg };
      })
      .filter(
        (o) =>
          o.avg > 0 &&
          o.now >= o.avg * (1 + S.budgetOverrunShare) &&
          o.extra >= S.budgetOverrunMinCents,
      )
      .sort((a, b) => b.extra - a.extra);
    if (over.length === 0) return null;
    const top = over[0];
    const label = top.group.replace(/_/g, " ").toLowerCase();
    return suggestion("spending", "budget_overrun", {
      title: `Set a budget for ${label}: last month ran well over your usual`,
      headline: headlineOf(`Set a ${label} budget`, Math.round(top.extra), "saves"),
      short: `You spent ${formatCents(top.now)} on ${label} last month, usually about ${formatCents(Math.round(top.avg))}.`,
      worthCents: Math.round(top.extra),
      worthKind: "saves",
      confidence: weakest([
        evidence("seen", profile.months, prior.length + 1, `months of ${label} spending`),
        // One month over isn't a pattern: a party or a trip looks the same.
        evidence("guessed", profile.months, 1, "month over your usual (one month isn't a pattern)"),
      ]),
      urgency: "later",
      why: `You spent ${formatCents(top.now)} on ${label} last month against about ${formatCents(Math.round(top.avg))} in the ${full.length === 1 ? "month" : `${full.length} months`} before.`,
      action: { label: "Set a budget", href: "/budgets" },
    });
  },
};

export const SPENDING_DETECTORS: readonly Detector[] = [
  duplicateSubscription,
  priceIncrease,
  trialConversion,
  billNegotiation,
  duplicateCharge,
  lowBalance,
  budgetOverrun,
];

import {
  ADVICE_DECISIONS,
  NEEDS_INCOME,
  NEEDS_WITHHOLDING,
  SAVING_DECISIONS,
  type DecisionTopic,
  ROTH_UNTIL_RATE,
  TRADITIONAL_FROM_RATE,
} from "@/config/tax-decisions";
import { federalParams, NoTaxParamsError } from "@/config/tax-params";
import { HOME_OFFICE_SIMPLIFIED } from "@/config/tax-rates";
import type { PrismaClient } from "@/generated/prisma/client";
import { debtFirst } from "@/lib/debt-first";
import { adviceMode } from "@/lib/advice-mode";
import { db as defaultClient } from "@/lib/db";
import { loadGiving } from "@/lib/giving";
import { loadHomeTaxes } from "@/lib/home-taxes";
import { loadInvestmentTaxes } from "@/lib/investment-taxes";
import { loadMultiYear } from "@/lib/multi-year";
import { loadPropertyTax } from "@/lib/property-tax";
import { loadSelfEmployed } from "@/lib/self-employed";
import { loadTaxSetAside } from "@/lib/tax-set-aside";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { loadTaxSavings } from "@/lib/tax-savings";
import { checkFrom } from "@/lib/tax-withholding";
import { formatCents, formatWholeDollars } from "@/lib/money";
import { dayLabel } from "@/lib/day-label";
import { chatToday } from "@/lib/today";
import { nonItemizerGift } from "@/planning/tax-estimate";
import { taxPaidText } from "@/planning/tax-estimate-copy";
import { formatPercent as pct } from "@/lib/percent";

// Direct answers to tax questions (taxes in the chat): three sentences or fewer, from the
// person's own numbers, as a decision (what to do) or a fact (what it is). Every answer is
// built from the same loaders as the rest of taxes, so it agrees with the page. Recommendations
// are demo advice: they carry the label in advice mode and, for a real account, say the fact
// without telling anyone what to do.

type Options = { client?: PrismaClient; now?: Date };

export type Decision = {
  topic: DecisionTopic;
  // Three sentences or fewer.
  text: string;
  // A recommendation: shown with the demo advice label in advice mode.
  advice: boolean;
  // Where the numbers are, for a button.
  href: string;
  // No income seen or told, so there's nothing for a "how sure" line to rest on.
  nothingWeighed: boolean;
  // The figures in the answer, in cents, so a test (or Claude) can check them.
  figures: number[];
};

// The law of the person's own calendar year, for an answer about "this year": the estimate's own
// when it is that year (or when Jane has no figures for the calendar year yet, so the answer names
// the year it used).
async function ownYearLaw(
  userId: string,
  estimateYear: number,
  estimateLaw: ReturnType<typeof federalParams>,
  { client, now }: { client: PrismaClient; now: Date },
) {
  const year = Number((await chatToday(userId, { client, now })).slice(0, 4));
  if (year === estimateYear) {
    return { year, limitYear: year, law: estimateLaw, sameYear: true };
  }
  try {
    return { year, limitYear: year, law: federalParams(year), sameYear: false };
  } catch (error) {
    if (error instanceof NoTaxParamsError) {
      // No figures for the calendar year yet: the estimate's year is named, and it is not "this year".
      return { year, limitYear: estimateYear, law: estimateLaw, sameYear: false };
    }
    throw error;
  }
}

export async function decideTax(
  userId: string,
  topic: DecisionTopic,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<Decision> {
  const [est, advice] = await Promise.all([
    loadTaxEstimate(userId, { client, now }),
    adviceMode(userId, { client }),
  ]);
  const e = est.estimate;
  // The estimate's own year's limits and deductions (NoTaxParamsError never reaches here: the estimate
  // was refused first).
  const law = federalParams(e.year);
  const href = "/taxes";
  const made = (text: string, figures: number[] = [], to = href): Decision => ({
    topic,
    text,
    advice: advice && ADVICE_DECISIONS.includes(topic),
    href: to,
    figures,
    nothingWeighed: e.totalIncomeCents === 0,
  });
  // A real account gets the fact and no recommendation (src/config/advice.ts).
  const noAdvice = (fact: string, figures: number[] = [], to = href) =>
    made(`${fact} I can only say what the numbers are, not what to do.`, figures, to);
  const recommend = (fact: string, figures: number[] = [], to = href) =>
    advice ? null : noAdvice(fact, figures, to);

  // Someone overdrawn or paying a high rate on debt is told to clear that first, before any
  // new contribution (the tax saving is smaller than the interest).
  if (advice && SAVING_DECISIONS.includes(topic)) {
    const stress = await debtFirst(userId, client);
    if (stress)
      return made(
        `Not yet. ${stress} Pay that down first: it costs you more than the tax saving would, and a new paycheck deferral would leave you shorter each month.`,
        [],
        "/debt",
      );
  }

  // No income seen or told: "a refund of $0" would be an answer about nothing.
  if (e.totalIncomeCents === 0 && NEEDS_INCOME.includes(topic)) {
    return made(
      "I can't see any income yet, so I can't work out your tax. Upload your bank statements or link a bank, or add your income on the taxes page.",
    );
  }
  // Take-home pay with no pay stub: tax has already come out of it, by an amount Jane can't see.
  // "Pay about $3,572 by Jan 15" would be wrong for most of the people reading it.
  if (!est.withholdingKnown && NEEDS_WITHHOLDING.includes(topic)) {
    return {
      ...made(
        "I can see your paychecks but not what's withheld from them, so I can't say whether you'll owe or get a refund. Add the figures from your latest pay stub and I'll check.",
      ),
      nothingWeighed: true,
    };
  }

  switch (topic) {
    case "itemize": {
      const d = e.deduction;
      const itemized = d.itemizedCents;
      // Like with like (Tax T6): what someone who does not itemize deducts is the standard deduction
      // plus the cash gifts they may take beside it (none before 2026), so that is what to compare.
      const gift =
        d.standardCents === 0 ? 0 : nonItemizerGift(law, e.filingStatus, est.input.charityCents);
      const standard = d.standardCents + gift;
      const diff = Math.abs(itemized - standard);
      const worth = Math.round(diff * e.marginalRate);
      // A separate return whose spouse itemizes has no standard deduction: nothing to choose between.
      if (d.standardCents === 0) {
        const forced = `Because your spouse itemizes, a separate return has no standard deduction, so your itemized deductions of ${formatCents(itemized)} are the ones counted.`;
        return recommend(forced, [itemized]) ?? made(forced, [itemized]);
      }
      const fact = `Your itemized deductions come to ${formatCents(itemized)} and the standard deduction${gift > 0 ? `, with ${formatCents(gift)} of gifts,` : ""} is ${formatCents(standard)}.`;
      const gate = recommend(fact, [itemized, standard]);
      if (gate) return gate;
      return itemized > standard
        ? made(
            `Itemize. ${fact} Itemizing lowers your federal tax by about ${formatWholeDollars(worth)}.`,
            [itemized, standard, worth],
            "/taxes?focus=life:home",
          )
        : made(
            `Take the standard deduction. ${fact} Itemizing would cost you about ${formatWholeDollars(worth)} more.`,
            [itemized, standard, worth],
          );
    }
    case "roth_conversion": {
      const years = await loadMultiYear(userId, { client, now, loaded: { estimate: est, advice } });
      const rate = e.marginalRate;
      const move = years.moves.find((m) => m.kind === "roth");
      const gate = recommend(`You're in the ${pct(rate)} bracket now.`, [], "/taxes/years");
      if (gate) return gate;
      return move
        ? made(
            `Yes, consider it: ${move.title.toLowerCase()}. It would save about ${formatWholeDollars(move.effectCents)} in tax over the years. A tax professional should confirm it.`,
            [move.effectCents],
            "/taxes/years",
          )
        : made(
            `Probably not this year. You're in the ${pct(rate)} bracket now and I don't see a year ahead with room in a lower one, so converting would cost more than it saves. The best time is a low-income year, like your first in retirement.`,
            [],
            "/taxes/years",
          );
    }
    case "withholding": {
      const check = checkFrom(est);
      const gate = recommend(
        check.status === "unknown"
          ? "I can't see enough of your pay to check."
          : `You're on course for ${e.refundCents >= 0 ? `a refund of ${formatWholeDollars(e.refundCents)}` : `owing ${formatWholeDollars(-e.refundCents)}`}.`,
        [e.refundCents],
      );
      if (gate) return gate;
      if (check.status === "unknown")
        return made(
          "I can't tell yet: I need to see your pay stubs to check your withholding.",
          [],
          "/taxes?focus=estimate:withholding",
        );
      if (check.status === "on_track")
        return made(
          `No, it's about right. You're on course for ${e.refundCents >= 0 ? `a refund of ${formatWholeDollars(e.refundCents)}` : `owing ${formatWholeDollars(-e.refundCents)}`}.`,
          [e.refundCents],
          "/taxes?focus=estimate:withholding",
        );
      const change = check.thisYear ?? check.fromJanuary;
      const per = Math.abs(change.perPaycheckCents);
      return check.status === "big_refund"
        ? made(
            `Yes, lower it. You're on course for a refund of ${formatWholeDollars(e.refundCents)}, your own money held until spring. A new W-4 would put about ${formatWholeDollars(per)} more in each paycheck.`,
            [e.refundCents, per],
            "/taxes?focus=estimate:withholding",
          )
        : made(
            `Yes, raise it. You're on course to owe about ${formatWholeDollars(-e.refundCents)} in April. A new W-4 would take about ${formatWholeDollars(per)} more from each paycheck to cover it.`,
            [-e.refundCents, per],
            "/taxes?focus=estimate:withholding",
          );
    }
    case "estimated": {
      const se = await loadSelfEmployed(userId, { client, now, loaded: { estimate: est, advice } });
      const next = se.federal.payments[0];
      if (se.federal.needed && next) {
        return made(
          `Yes. After withholding you'd owe about ${formatWholeDollars(se.federal.owedCents)}, so pay about ${formatWholeDollars(next.cents)} by ${dayLabel(next.date, { year: true })} and the rest on the later dates.`,
          [se.federal.owedCents, next.cents],
          "/taxes/self-employed",
        );
      }
      return made(
        se.active
          ? `No. What you'd owe after withholding is under $1,000, so there's no penalty for skipping the quarterly payments.`
          : `No. Your employer's withholding covers your tax, and you're on course for ${e.refundCents >= 0 ? `a refund of ${formatWholeDollars(e.refundCents)}` : `owing ${formatWholeDollars(-e.refundCents)}`}.`,
        [e.refundCents],
        "/taxes/self-employed",
      );
    }
    case "k401": {
      const s = (
        await loadTaxSavings(userId, { client, now, loaded: { estimate: est, advice } })
      ).savings.find((x) => x.key === "retirement");
      const limit = law.contributionLimits.value.workplace;
      const gate = recommend(`The ${e.year} limit for a 401(k) is ${formatCents(limit)}.`, [limit]);
      if (gate) return gate;
      return s
        ? made(
            `Yes, if you can spare it. ${s.title}. By my estimate that is about ${formatWholeDollars(s.estimateCents)} less tax this year.`,
            [s.estimateCents, limit],
          )
        : made(
            `It would lower your tax by about ${pct(e.marginalRate)} of what you put in, up to the ${formatCents(limit)} limit. I can't see how much you've put in this year, so I can't size it.`,
            [limit],
          );
    }
    case "ira": {
      const rate = e.marginalRate;
      const limit = law.contributionLimits.value.ira;
      const gate = recommend(
        `You're in the ${pct(rate)} bracket, and the IRA limit is ${formatCents(limit)}.`,
        [limit],
      );
      if (gate) return gate;
      const pick =
        rate >= TRADITIONAL_FROM_RATE
          ? `A traditional IRA: at ${pct(rate)}, the deduction now (about ${formatWholeDollars(Math.round(limit * rate))} on a full ${formatCents(limit)}) is worth more than tax-free growth later.`
          : rate <= ROTH_UNTIL_RATE
            ? `A Roth IRA: at ${pct(rate)}, paying tax now is cheap and the growth comes out tax-free.`
            : `Either works at ${pct(rate)}: a Roth if you expect a similar or higher bracket later, a traditional IRA if you expect a lower one.`;
      return made(`${pick} Income limits can block a direct Roth IRA at higher incomes.`, [limit]);
    }
    case "hsa": {
      const limit = law.contributionLimits.value.hsaSelf;
      const gate = recommend(`The ${e.year} HSA limit is ${formatCents(limit)} for one person.`, [
        limit,
      ]);
      if (gate) return gate;
      return made(
        `Only if your health plan is high-deductible, which I can't see from your accounts. If it is, up to ${formatCents(limit)} a year goes in tax-free and saves about ${formatWholeDollars(Math.round(limit * e.marginalRate))} at your ${pct(e.marginalRate)} bracket.`,
        [limit],
      );
    }
    case "property": {
      const p = await loadPropertyTax(userId, { client, now, loaded: { estimate: est, advice } });
      if (!p.gap)
        return made(
          "I can't say yet: I need your home's assessed value and what it would sell for.",
          [],
          "/taxes/property",
        );
      const gate = recommend(
        `Your home is assessed ${Math.round(p.gap.gapRate * 100)}% ${p.gap.gapCents > 0 ? "over" : "under"} its market value.`,
        [p.gap.assessedCents, p.gap.marketCents],
        "/taxes/property",
      );
      if (gate) return gate;
      return p.suggested
        ? made(
            `Yes. You're assessed at ${formatWholeDollars(p.gap.assessedCents)} against a market value of ${formatWholeDollars(p.gap.marketCents)}, and an appeal could save about ${formatWholeDollars(p.gap.savingCents)} a year. ${p.window.text}`,
            [p.gap.assessedCents, p.gap.marketCents, p.gap.savingCents],
            "/taxes/property",
          )
        : made(
            `Probably not. The gap is ${Math.round(p.gap.gapRate * 100)}%, which is ${p.window.status === "closed" ? "over the line but the window has closed" : "too small to be worth the effort"}.`,
            [p.gap.assessedCents, p.gap.marketCents],
            "/taxes/property",
          );
    }
    case "harvest": {
      const inv = await loadInvestmentTaxes(userId, e.year, { client, now });
      const gate = recommend(
        "Harvesting a loss means selling a holding below what you paid.",
        [],
        "/taxes?focus=estimate:investments",
      );
      if (gate) return gate;
      const top = inv.harvest[0];
      return top
        ? made(
            `Yes, ${inv.harvest.length === 1 ? "one holding is" : `${inv.harvest.length} holdings are`} below cost. Selling ${top.holding.name} would realise a loss of ${formatWholeDollars(top.lossCents)}, which lowers your tax by about ${formatWholeDollars(Math.round(Math.min(top.lossCents, 300_000) * e.marginalRate))}. Don't buy the same thing back for 30 days.`,
            [top.lossCents],
            "/taxes?focus=estimate:investments",
          )
        : made(
            "No. I don't see a holding in a taxable account that's below what you paid, so there's no loss to harvest.",
            [],
            "/taxes?focus=estimate:investments",
          );
    }
    case "donate_stock": {
      const g = await loadGiving(userId, { client, now, loaded: { estimate: est, advice } });
      const gate = recommend(
        `You've given ${formatCents(g.totalCents)} this year.`,
        [g.totalCents],
        "/taxes?focus=life:giving",
      );
      if (gate) return gate;
      const shares = g.options.find((o) => o.key === "shares");
      return shares
        ? made(
            `Yes. Giving shares you've held over a year, instead of cash, saves about ${formatWholeDollars(shares.savesCents)} because you skip the tax on their gain.`,
            [shares.savesCents],
            "/taxes?focus=life:giving",
          )
        : made(
            `Not at your level of giving. You've given ${formatCents(g.totalCents)} this year, and the standard deduction is bigger than your itemized total, so the gift wouldn't change your tax.`,
            [g.totalCents],
            "/taxes?focus=life:giving",
          );
    }
    case "home_office": {
      const se = await loadSelfEmployed(userId, { client, now, loaded: { estimate: est, advice } });
      // The rule is a fact, and whether Jane sees self-employment income is too.
      const rule = `The home office deduction is for people who work for themselves, for a room used only for work: ${formatCents(HOME_OFFICE_SIMPLIFIED.perSquareFoot)} a square foot, up to ${HOME_OFFICE_SIMPLIFIED.maxSquareFeet} square feet.`;
      const gate = recommend(
        `${rule} ${se.active ? "I see self-employment income in your accounts." : "I don't see self-employment income in your accounts."}`,
        [],
        "/taxes/self-employed",
      );
      if (gate) return gate;
      return se.active
        ? made(
            `Yes, if you use a room only for work. It's $5 a square foot up to 300, so ${se.homeOffice.sqft ? `your ${se.homeOffice.sqft} square feet is ${formatCents(se.homeOffice.deductionCents)}` : "tell me the size and I'll work it out"}.`,
            [se.homeOffice.deductionCents],
            "/taxes/self-employed",
          )
        : made(
            "No. If you're an employee you can't deduct a home office; only the self-employed can. I don't see freelance income in your accounts.",
            [],
            "/taxes/self-employed",
          );
    }
    case "owe":
    case "refund": {
      const fed = e.refundCents;
      const state = e.state;
      const stateLine =
        state && state.kind !== "none"
          ? ` ${state.code}: ${state.refundCents >= 0 ? `a refund of ${formatWholeDollars(state.refundCents)}` : `owing ${formatWholeDollars(-state.refundCents)}`}.`
          : "";
      return made(
        `Federal: ${fed >= 0 ? `you're on course for a refund of ${formatWholeDollars(fed)}` : `you're on course to owe ${formatWholeDollars(-fed)}`}.${stateLine} That's an estimate from your income so far, projected to the end of the year.`,
        [fed, state?.refundCents ?? 0],
      );
    }
    case "refund_why": {
      const tax = e.totalTaxCents;
      const paid = e.paidCents;
      return made(
        `Your federal tax comes to ${formatWholeDollars(tax)} and about ${formatWholeDollars(paid)} is being withheld, so the ${e.refundCents >= 0 ? "refund" : "bill"} is ${formatWholeDollars(Math.abs(e.refundCents))}. The more that comes out of each paycheck beyond your tax, the bigger the refund; deductions and credits you can claim shrink the tax itself.`,
        [tax, paid, e.refundCents],
        "/taxes?focus=estimate:withholding",
      );
    }
    case "effective_rate": {
      const rate = e.totalIncomeCents > 0 ? e.totalTaxCents / e.totalIncomeCents : 0;
      return made(
        `Your effective federal rate is about ${(rate * 100).toFixed(1)}%: ${formatWholeDollars(e.totalTaxCents)} of tax on ${formatWholeDollars(e.totalIncomeCents)} of income. Your top rate is ${pct(e.marginalRate)}, which applies only to your last dollars.`,
        [e.totalTaxCents, e.totalIncomeCents],
      );
    }
    case "paid": {
      const { text, figures } = taxPaidText({
        withholdingKnown: est.withholdingKnown,
        withheldSoFarCents: est.pay.soFar.federalWithheldCents,
        withheldProjectedCents: est.input.federalWithheldCents,
        estimatedPaidCents: est.input.federalEstimatedPaidCents,
        totalTaxCents: e.totalTaxCents,
      });
      return made(text, figures);
    }
    case "deductions": {
      const d = e.deduction;
      const parts = [
        ["mortgage interest", d.itemized.mortgageInterestCents],
        ["state and local taxes", d.itemized.stateLocalTaxCents],
        ["charity", d.itemized.charityCents],
        ["medical costs over the floor", d.itemized.medicalCents],
      ].filter(([, c]) => (c as number) > 0) as [string, number][];
      const list = parts.map(([n, c]) => `${n} ${formatWholeDollars(c)}`).join(", ");
      // The standard deduction with the gifts a person who does not itemize may take beside it.
      const gift =
        d.standardCents === 0 ? 0 : nonItemizerGift(law, e.filingStatus, est.input.charityCents);
      const standardWords =
        d.standardCents === 0
          ? "There is no standard deduction on your return (a separate return whose spouse itemizes has none)"
          : `You can deduct the standard ${formatWholeDollars(d.standardCents)}${gift > 0 ? ` plus ${formatWholeDollars(gift)} of gifts` : ""}, or itemize`;
      return made(
        `${standardWords}${d.standardCents === 0 ? ", so you itemize" : ""}${list ? ` (${list}, ${formatWholeDollars(d.itemizedCents)} in all)` : d.standardCents === 0 ? "" : " if your costs add up to more"}. ${d.kind === "itemized" ? "Itemizing is the bigger one for you." : "The standard deduction is the bigger one for you."}`,
        [d.standardCents + gift, d.itemizedCents],
      );
    }
    case "setaside": {
      const se = await loadSelfEmployed(userId, { client, now, loaded: { estimate: est, advice } });
      // The same figure Safe to spend holds back and the card brings up.
      const aside = await loadTaxSetAside(userId, { client, now });
      if (aside.status === "needed") {
        const left = formatWholeDollars(aside.holdCents);
        const unpaid = aside.notYetPaidCents ?? aside.holdCents;
        return made(
          advice
            ? `About ${left} so far: that's the tax on your income so far, less what's withheld and paid. It's an estimate.`
            : `About ${formatWholeDollars(unpaid)} of your ${aside.year} tax so far isn't withheld or paid yet. That's an estimate.`,
          [aside.holdCents, unpaid],
          "/taxes?focus=estimate:set-aside",
        );
      }
      if (aside.status === "unknown")
        return made(
          "I can't tell yet: tax may be withheld from your pay before it reaches you, but I can't see how much. Your own figure on your Taxes page would settle it.",
          [],
          "/taxes?focus=estimate:set-aside",
        );
      // Money kept apart is still to pay: nobody has set this aside for them but themselves.
      if (aside.status === "covered" && aside.keptApartCents > 0) {
        const unpaid = aside.notYetPaidCents ?? aside.keptApartCents;
        return made(
          `About ${formatWholeDollars(unpaid)} of your ${aside.year} tax so far isn't withheld or paid yet. What you keep apart covers it, and it's an estimate.`,
          [unpaid, aside.keptApartCents],
          "/taxes?focus=estimate:set-aside",
        );
      }
      if (!se.active) {
        const per = est.paychecks.withheldPerPaycheckCents ?? 0;
        return made(
          `Nothing: your employer already sets it aside${per > 0 ? ` (about ${formatWholeDollars(per)} a paycheck)` : ""}. Only income with no tax withheld, like freelance pay, needs a share put aside.`,
          [per],
        );
      }
      return made(
        `About ${Math.round(se.setAsideRate * 100)}% of each payment. That's the tax your freelance income adds, as a share of what comes in.`,
        [],
        "/taxes/self-employed",
      );
    }
    case "est_due": {
      const se = await loadSelfEmployed(userId, { client, now, loaded: { estimate: est, advice } });
      const next = se.federal.payments[0];
      return next && se.federal.needed
        ? made(
            `Your next estimated payment, about ${formatWholeDollars(next.cents)}, is due ${dayLabel(next.date, { year: true })}.`,
            [next.cents],
            "/taxes/self-employed",
          )
        : made(
            `The dates are April 15, June 15, September 15 and January 15, but you don't need to pay: ${se.active ? "what you'd owe is under $1,000" : "your employer's withholding covers you"}.`,
            [],
            "/taxes/self-employed",
          );
    }
    case "must_file": {
      const std = law.standardDeduction.value[e.filingStatus];
      const income = e.totalIncomeCents;
      return made(
        income > std
          ? `Yes. Your income of ${formatWholeDollars(income)} is over the ${formatCents(std)} standard deduction. Even under it you'd file to get back what was withheld.`
          : `Probably not: your income of ${formatWholeDollars(income)} is under the ${formatCents(std)} standard deduction. File anyway if tax was withheld, to get it back.`,
        [income, std],
      );
    }
    case "k401_limit": {
      // "This year" is the person's own calendar year, which from January to April is not the year of
      // the estimate (still last year's): that year's limit, named, and its room only when the pay
      // stubs read are that year's (walk fault 5: "The 2026 limit ... leaves $20,851 of room" on Jan 15).
      const mine = await ownYearLaw(userId, e.year, law, { client, now });
      const limit = mine.law.contributionLimits.value.workplace;
      const put = est.pay.projected.retirementCents;
      const room = !mine.sameYear
        ? mine.limitYear === mine.year
          ? `I don't have your ${mine.year} paychecks yet, so I can't tell how much of it is left.`
          : `Jane doesn't have the IRS figures for ${mine.year} yet, so that is the latest limit, and I can't tell how much of ${mine.year}'s is left.`
        : put > 0
          ? `Your pay stubs show a 401(k) deferral that comes to about ${formatWholeDollars(put)} this year (no retirement account is linked, so I can't see the balance), which leaves ${formatWholeDollars(Math.max(0, limit - put))} of room.`
          : "I don't see a 401(k) deferral on your pay stubs, so I can't tell how much of it is left.";
      return made(
        `The ${mine.limitYear} limit for a 401(k) is ${formatCents(limit)} (more from age 50). ${room}`,
        mine.sameYear ? [limit, put] : [limit],
      );
    }
    case "mortgage_interest": {
      const h = await loadHomeTaxes(userId, { client, now, loaded: { estimate: est } });
      const m = h.mortgageInterest;
      return m
        ? made(
            `${m.note ? `${formatWholeDollars(m.cents)} of your mortgage interest can be deducted` : `All ${formatWholeDollars(m.cents)} of your mortgage interest can be deducted`}, but only if you itemize; the limit applies to loans over ${formatWholeDollars(e.filingStatus === "married_separate" ? law.mortgageDebt.value.marriedSeparate : law.mortgageDebt.value.normal)}. ${e.deduction.kind === "itemized" ? "You're itemizing, so it counts." : "You're taking the standard deduction, so it doesn't change your tax."}`,
            [m.cents],
            "/taxes?focus=life:home",
          )
        : made(
            "I don't see a mortgage in your accounts, so there's no mortgage interest to deduct.",
            [],
            "/taxes?focus=life:home",
          );
    }
  }
}

import { UPLOAD_INSTITUTION } from "@/config/investing";
import { areaOfCapability } from "@/config/areas";
import { SIMULATED_PARTNER } from "@/config/brokerage";
import { investingTree, monthsToShow } from "@/lib/area-pages/investing";
import { cryptoTotal } from "@/lib/crypto/crypto";
import { loadReturns } from "@/lib/investments/returns";
import { autopilotOf } from "@/lib/autopilot";
import { investmentsByHerself } from "@/lib/jane-agent/investments/replies";
import { autopilotFor } from "@/lib/sector-autopilot";
import { scopedFor } from "@/lib/db-scoped";
import { brokerageAsks } from "@/lib/investing/brokerage-balance";
import { loadInvestments } from "@/lib/investments/holdings";
import { profileOf } from "@/lib/investments/profile";
import { profileSummary } from "@/planning/investor-profile";
import { BEST_FIRST, SAID_YES } from "./tree";

// Everything the Investing tree is built from (docs/design/area-pages.md), loaded once for the
// page and for the home tree, so both show the same statuses.
export async function loadInvestingArea(userId: string) {
  const db = scopedFor(userId);
  const data = await loadInvestments(userId);
  const [answers, simulated, level, investing, returns, crypto, suggestions] = await Promise.all([
    profileOf(userId),
    // Spec step 133: holdings shaped by simulated orders say so.
    db.brokerageOrders.count({ where: { partner: SIMULATED_PARTNER } }),
    // Spec step 137: what Jane does on its own at the person's autopilot level.
    autopilotOf(userId),
    // Spec step 141: what the Investing area may do by itself.
    autopilotFor(userId, "investing"),
    // Spec step 156: how they've done.
    loadReturns(userId, { investments: data }),
    // Spec step 161: crypto, read-only, counted in the mix.
    cryptoTotal(userId),
    // Jane's open ideas on real money in this area.
    db.suggestions.findMany({
      where: { status: { in: [...SAID_YES] } },
      select: {
        status: true,
        key: true,
        capability: true,
        topic: true,
        headline: true,
        short: true,
        why: true,
        worthCents: true,
        worthKind: true,
        urgency: true,
        actionLabel: true,
        actionHref: true,
      },
      orderBy: [...BEST_FIRST],
    }),
  ]);
  // Rows of the removed practice ideas ("practice_…") may still be stored: never listed.
  const mine = suggestions.filter(
    (s) => areaOfCapability(s.capability) === "investments" && !s.topic.startsWith("practice_"),
  );
  const byHerself = investmentsByHerself(level, investing);
  const profile = profileSummary(answers, data.asOf);
  const months = monthsToShow(data.months);
  const max = Math.max(1, ...months.map((m) => m.totalCents ?? 0));
  const hasMonths = months.length > 0;

  const { asks } = await brokerageAsks(db);
  const area = investingTree({
    suggestions: mine,
    toAnswer: asks.length,
    accounts: data.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      balanceCents: a.balanceCents,
      holdings: a.holdings.length,
      told: a.holdings.length === 0 && a.institution === UPLOAD_INSTITUTION,
    })),
    totalCents: data.totalCents,
    byType: data.byAssetClass.length,
    cryptoCents: crypto,
    profile: { complete: profile.complete, label: profile.complete ? profile.label : null },
    returns: { periods: returns.periods.length },
    months: hasMonths,
  });
  return {
    data,
    simulated,
    investing,
    returns,
    crypto,
    mine,
    byHerself,
    profile,
    max,
    months,
    hasMonths,
    area,
  };
}

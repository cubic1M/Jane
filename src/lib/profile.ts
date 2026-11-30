import { onlyDemoBank } from "@/lib/only-demo-bank";
import type { PrismaClient } from "@/generated/prisma/client";
import { parseChildren } from "@/planning/family-taxes";
import { roomFromPlan, tradeGoalOf } from "@/planning/goal-tradeoffs";
import { PAY_PERIODS } from "@/config/benefits";
import { profileHistoryStart } from "@/config/profile";
import { db as defaultClient } from "@/lib/db";
import { dataReach } from "@/lib/data-reach";
import { localDate, timezoneOf, todayOf } from "@/lib/today";
import { scopedFor } from "@/lib/db-scoped";
import { loadCounting, onlyCountedRows, reconcileLiabilities } from "@/lib/account-copies";
import { isFilingStatus } from "@/config/tax";
import { loadFiling, mirrorFilingToProfile, saveToldFiling } from "@/lib/filing-status";
import { markPrimerStale } from "@/lib/jane-agent/primer-store";
import { loadTaxHouseholds } from "@/lib/tax-facts/load";
import { loadTaxFigures } from "@/lib/tax-rule-figures";
import { forgetToldRecord, syncRecord } from "@/lib/tax-facts/through";
import { deletePreference, savePreference } from "@/lib/jane-agent/preferences";
import { listFacts, toldFromFacts } from "@/lib/memory/facts";
import { buildProfile, type Profile, type ProfileInput, type Told } from "@/profile/build";
import { FACT_KEYS, type FactKey, factSpec, factWords } from "@/profile/facts";
import { isoDay as dayOf } from "@/lib/dates";
import { cachedCopy } from "@/lib/read-cache";
import { formatWholeDollars as dollars } from "@/lib/money";
import { systemDb } from "@/lib/system-db";
import { openBooks } from "@/lib/books";
import { loadCardInterest } from "@/lib/card-interest";
import { disasterFeedFor } from "@/lib/disaster-feed";
import { latestDraftCheck } from "@/lib/draft-return";
import { loadEquityTax } from "@/lib/equity-tax";
import { listGoals } from "@/lib/goals";
import { listPolicies } from "@/lib/insurance/policies";
import { loadMatchPace } from "@/lib/investments/match-pace";
import { subscriptionYear } from "@/lib/jane-agent/recurring";
import { taxSetAsideForDetector } from "@/lib/tax-set-aside";
import { rescanAfterAnswer } from "@/lib/rescan-after-answer";
import { HOLDINGS_ORDER } from "@/lib/investments/holdings-order";

// The picture of you (spec step 253), loaded for one person: what the bank shows, what they
// told Jane here and what they answered elsewhere (their tax, insurance and investor
// answers), so every sector reads one profile instead of its own guesses. A correction is
// saved as a Jane preference (kind "fact", key "profile:<fact>"), which Settings lists and
// the person can delete, and is also written to the older answer it replaces so the code
// that still reads that sees the same.

type Options = { client?: PrismaClient; now?: Date };

type HoldingRow = {
  accountId: string;
  valueCents: number;
  costBasisCents: number | null;
  security: { ticker: string | null; isCashEquivalent: boolean; type: string | null } | null;
};

// A holding as the profile counts it. Its security can come back missing although the schema
// requires one: Prisma reads the relation in a second query, and a sync that replaces the
// demo bank's securities in between leaves it null (it crashed /insurance once). The holding
// still counts at its value, with no ticker and not as cash.
export function profileHolding(h: HoldingRow) {
  return {
    accountId: h.accountId,
    valueCents: h.valueCents,
    basisCents: h.costBasisCents,
    ticker: h.security?.ticker ?? null,
    isCash: h.security ? h.security.isCashEquivalent || h.security.type === "cash" : false,
  };
}

const PREF_PREFIX = "profile:";
// The key prefix of a profile answer, for code that seeds one (the demo bank's sample people).
export const PROFILE_FACT_PREFIX = PREF_PREFIX;

// The raw rows a profile is built from, with what the person told Jane. Detectors (spec step
// 254) get these beside the profile, for the figures that are theirs ("you pay $1,240").
export async function loadProfileInput(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<ProfileInput> {
  // Asked by many detectors and Jane's brief in one sync: read once there (src/lib/read-cache.ts).
  return cachedCopy(`profileInput:${userId}:${now.toISOString()}`, client, () =>
    loadProfileInputFrom(userId, { client, now }),
  );
}

async function loadProfileInputFrom(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<ProfileInput> {
  const db = scopedFor(userId, client);
  // The person's day, and the year of data counted back from its start: from the clock, a payment
  // made a year ago today fell out at 7pm (night round 11-06: "23 gym payments" became 22).
  const [today, timezone] = await Promise.all([
    todayOf(userId, { client, now }),
    timezoneOf(userId, { client }),
  ]);
  // Counted back from where the data reaches (src/lib/data-reach.ts): today for a current bank,
  // the end of an old upload's statements, so its year doesn't shrink a day at a time.
  const since = profileHistoryStart(new Date(`${await dataReach(db, today, timezone)}T00:00:00Z`));
  // One counted set for the whole load: the accounts, their lines, holdings and liabilities all agree.
  const counting = await loadCounting(db);
  const countedRows = await onlyCountedRows(counting);
  const [
    allTransactions,
    allAccounts,
    liabilityRows,
    holdings,
    prefs,
    tax,
    insurance,
    investor,
    unread,
    reporting,
    familyCredit,
    report,
    values,
    named,
    membership,
    healthPolicy,
    fsa,
    known,
    found,
    filing,
  ] = await Promise.all([
    db.transactions.findMany({
      where: { date: { gt: since, lte: new Date(`${today}T00:00:00Z`) } },
      select: {
        date: true,
        amountCents: true,
        description: true,
        merchantName: true,
        pfcDetailed: true,
        accountId: true,
        source: true,
        createdAt: true,
      },
      // Oldest first, a day's lines by what they say: a list built from them (a card's payees,
      // "Xfinity and Verizon Wireless") reads the same on every load, not in the table's order,
      // which a sync's updates move (#2165's sweep, 11-20). The id last, for lines alike.
      orderBy: [{ date: "asc" }, { description: "asc" }, { amountCents: "asc" }, { id: "asc" }],
    }),
    db.accounts.findMany({
      select: {
        id: true,
        name: true,
        type: true,
        subtype: true,
        currentBalanceCents: true,
        availableBalanceCents: true,
        itemId: true,
        mask: true,
        item: { select: { institutionName: true } },
      },
    }),
    db.liabilities.findMany({
      select: {
        accountId: true,
        kind: true,
        aprBps: true,
        hasPmi: true,
        payoffDate: true,
        minimumPaymentCents: true,
        description: true,
        originationDate: true,
        repaymentPlan: true,
        loanStatus: true,
        loanStatusEndDate: true,
        ytdInterestPaidCents: true,
        lastPaymentDate: true,
        updatedAt: true,
      },
    }),
    db.holdings.findMany({
      where: countedRows,
      select: {
        accountId: true,
        valueCents: true,
        costBasisCents: true,
        security: { select: { ticker: true, isCashEquivalent: true, type: true } },
      },
      orderBy: [...HOLDINGS_ORDER],
    }),
    db.janePreferences.findMany({
      where: { kind: "fact", OR: [{ key: { startsWith: PREF_PREFIX } }, { key: "income" }] },
      select: { key: true, value: true },
    }),
    db.taxProfiles.findFirst({
      select: {
        filingStatus: true,
        childrenUnder17: true,
        otherDependants: true,
        familyChildren: true,
        answered: true,
        state: true,
      },
    }),
    db.insuranceProfiles.findFirst({ select: { housing: true } }),
    db.investorProfiles.findFirst({ select: { age: true, ageOn: true, dropReaction: true } }),
    db.policyReadings.count({ where: { status: "waiting" } }),
    db.rentReporting.findFirst({ select: { id: true } }),
    db.familyCredit.findMany({
      select: { kind: true, balanceCents: true, monthlyPaymentCents: true, missed: true },
    }),
    db.creditReports.findFirst({
      orderBy: [{ pulledOn: "desc" }, { createdAt: "desc" }],
      select: { cardLimitCents: true, score: true },
    }),
    db.valuesPreferences.findFirst({ select: { excludes: true } }),
    db.accountBeneficiaries.findMany({ select: { accountId: true } }),
    scopedFor(userId, client).householdMembers.findUnique({
      where: { userId },
      select: { householdId: true },
    }),
    db.insurancePolicies.findFirst({
      where: { kind: "health", status: "active", deductibleCents: { not: null } },
      select: { carrier: true, deductibleCents: true, coverage: true },
    }),
    db.employerBenefits.findFirst({
      where: { kind: "fsa", status: { not: "declined" } },
      select: { perPayCents: true, payFrequency: true },
    }),
    // What the person said or showed, remembered (src/lib/memory/): "I rent" in the chat.
    listFacts(userId, { client }),
    // What the report shows, so a suggestion on the same topic says the same figure (gate B).
    db.findings.findMany({
      where: { status: { in: ["new", "shown"] } },
      select: { type: true, annualSavingsCents: true, confidence: true, evidence: true },
    }),
    // How they file, from the two places they may have said it (src/lib/filing-status.ts).
    loadFiling(userId, { client }),
  ]);
  // What they said, settled by the rule (the newer answer when the two stores differ): the one
  // status every detector, the estimate, the Taxes page and the chat read.
  const filingSaid =
    filing.read.source === "told" || filing.read.source === "profile" ? filing.read.status : null;
  const filingStatus = filingSaid ?? tax?.filingStatus ?? null;
  // Books QA: an account linked twice (through two logins) counts once.
  const copies = counting.copies;
  // What the lender reported on either link of a loan linked twice (rate, interest paid).
  const liabilities = reconcileLiabilities(counting, liabilityRows);
  const accounts = allAccounts.filter((a) => !copies.has(a.id));
  const transactions = allTransactions.filter((t) => !copies.has(t.accountId));
  // Other people in their household in Jane (spec step 264), not counting them.
  const householdMembers = membership
    ? await systemDb(
        "Household: counts the other members, whose rows jane_rls can't see",
        client,
      ).householdMember.count({
        where: { householdId: membership.householdId, userId: { not: userId } },
      })
    : 0;

  // What Jane remembers them saying comes first, then answers given elsewhere; a correction made
  // here wins over them all.
  const told: Told = toldFromFacts(known);
  if (tax?.answered.includes("dependants")) {
    const kids = (tax.childrenUnder17 ?? 0) + (tax.otherDependants ?? 0);
    told.has_children = kids > 0;
  }
  if (filingStatus?.startsWith("married") && told.has_children !== true) told.household = "couple";
  if (insurance?.housing === "own" || insurance?.housing === "rent")
    told.housing = insurance.housing;
  if (investor?.age != null) {
    const years = investor.ageOn
      ? Math.floor((now.getTime() - investor.ageOn.getTime()) / (365.25 * 86_400_000))
      : 0;
    told.age = investor.age + Math.max(0, years);
  }
  if (investor?.dropReaction) told.risk = investor.dropReaction;
  // Spec step 239: "that's wrong" on an income figure is what they told Jane they earn.
  const incomeSaid = (prefs.find((p) => p.key === "income")?.value as { monthlyCents?: unknown })
    ?.monthlyCents;
  if (typeof incomeSaid === "number" && incomeSaid > 0)
    told.monthly_income = Math.round(incomeSaid);
  for (const p of prefs) {
    if (!p.key.startsWith(PREF_PREFIX)) continue;
    const key = p.key.slice(PREF_PREFIX.length);
    const value = (p.value as { value?: unknown } | null)?.value;
    if (
      (FACT_KEYS as readonly string[]).includes(key) &&
      ["string", "number", "boolean"].includes(typeof value)
    ) {
      told[key as FactKey] = value as string | number | boolean;
    }
  }

  // Everything a sample person has is the demo bank's: a made-up US citizen, so the credits that
  // are for residents only (src/planning/tax-engine/residency-gate.ts) show on their pages. Not
  // stored (the demo bank leaves no trace), and anything they answer wins.
  const sample = await onlyDemoBank(userId, client);
  if (told.tax_residency === undefined && sample) told.tax_residency = "citizen";

  // The settled answer comes last: it is the told fact or the profile row, whichever is newer. A
  // sample person's seeded profile row is not an answer the card has heard: the demo still asks
  // them how they file (src/config/people.ts firstQuestion), until they say.
  if (filingSaid && (filing.read.source === "told" || !sample || told.filing_status !== undefined))
    told.filing_status = filingSaid;

  const onlyCard = accounts.filter((a) => a.type === "credit").length === 1;
  const taxHouseholds = await loadTaxHouseholds(userId, today, { client, now });
  const taxFigures = await loadTaxFigures(userId, taxHouseholds, { client, now });
  return {
    today,
    transactions: transactions.map((t) => ({
      date: dayOf(t.date),
      amountCents: t.amountCents,
      description: t.description,
      pfc: t.pfcDetailed,
      accountId: t.accountId,
      merchantName: t.merchantName,
      ...(t.source === "csv" ? { uploadedOn: localDate(t.createdAt, timezone) } : {}),
    })),
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      institution: a.item?.institutionName ?? null,
      type: a.type,
      subtype: a.subtype,
      balanceCents: a.currentBalanceCents ?? 0,
      balanceKnown: a.currentBalanceCents != null,
      // A card's limit is what is owed plus what is still available.
      limitCents:
        a.type === "credit" && a.currentBalanceCents != null && a.availableBalanceCents != null
          ? a.currentBalanceCents + a.availableBalanceCents
          : // The credit report's total limit is one card's limit when there is one card.
            a.type === "credit" && onlyCard
            ? (report?.cardLimitCents ?? null)
            : null,
    })),
    holdings: holdings.map(profileHolding),
    liabilities: liabilities.map((l) => ({
      accountId: l.accountId,
      kind: l.kind,
      aprBps: l.aprBps,
      hasPmi: l.hasPmi,
      payoffDate: l.payoffDate ? dayOf(l.payoffDate) : null,
      minimumCents: l.minimumPaymentCents,
      description: l.description,
      originationDate: l.originationDate ? dayOf(l.originationDate) : null,
      repaymentPlan: l.repaymentPlan,
      loanStatus: l.loanStatus,
      loanStatusEndDate: l.loanStatusEndDate ? dayOf(l.loanStatusEndDate) : null,
      ytdInterestPaidCents: l.ytdInterestPaidCents,
      // Each sync writes the lender's figures, and nothing else updates the row: its last write is
      // the day they were read.
      ytdInterestReadOn: dayOf(l.updatedAt),
      lastPaymentDate: l.lastPaymentDate ? dayOf(l.lastPaymentDate) : null,
    })),
    state: tax?.state ?? null,
    // The person, a spouse on a joint return, and dependants, once they've answered both.
    householdSize:
      tax?.answered.includes("dependants") && filingStatus
        ? 1 +
          (filingStatus === "married_joint" ? 1 : 0) +
          (tax.childrenUnder17 ?? 0) +
          (tax.otherDependants ?? 0)
        : null,
    childAgesKnown: parseChildren(tax?.familyChildren).length > 0,
    creditScore: report?.score ?? null,
    valuesExcludes: values?.excludes ?? [],
    namedAccountIds: [...new Set(named.map((n) => n.accountId))],
    findings: found.map(({ evidence, ...f }) => ({ ...f, ...billEvidence(f.type, evidence) })),
    told,
    unreadPolicyDocuments: unread,
    rentReportingOn: reporting !== null,
    familyCredit: {
      helped: familyCredit.filter((f) => f.kind !== "cosigned").length,
      cosignedOwedCents: familyCredit
        .filter((f) => f.kind === "cosigned")
        .reduce((s, f) => s + (f.balanceCents ?? 0), 0),
      cosignedMissed: familyCredit.filter((f) => f.kind === "cosigned" && f.missed).length,
      cosignedPaymentCents: familyCredit
        .filter((f) => f.kind === "cosigned")
        .reduce((s, f) => s + (f.monthlyPaymentCents ?? 0), 0),
    },
    extras: {
      householdMembers,
      ...(await sectorFigures(userId, client, now, today)),
      practiceIdeas: await import("@/lib/practice/ideas").then((m) =>
        m.openPracticeIdeas(userId, { client, now }),
      ),
    },
    healthPlan: healthPlanOf(healthPolicy),
    taxHouseholds,
    taxFigures,
    fsaElectionCents: fsa
      ? fsa.perPayCents * (PAY_PERIODS[fsa.payFrequency as keyof typeof PAY_PERIODS] ?? 12)
      : null,
  };
}

// The figures the brief shares with the chat's answers, computed by the same code the chat's
// tools use (so the two cannot differ): the employer match left on the table, and the RSU
// withholding that falls short. The insurance shop's saving and the practice ideas are loaded
// late: they reach this file again.
// `today` is the person's own day (src/lib/today.ts): this month, last month and this year are
// theirs, not UTC's (gate C's calendar sweep, 11-15: at 7pm on Oct 31 in Los Angeles it was
// already November in UTC, and the goals' room this month changed).
async function sectorFigures(userId: string, client: PrismaClient, now: Date, today: string) {
  const db = scopedFor(userId, client);
  const hasStock =
    (await db.accounts.count({ where: { subtype: "stock plan" } })) > 0 ||
    (await db.equityEvents.count()) > 0;
  // Spec step 296: whether the practice-portfolio suggestion still applies.
  const practice = await db.practicePortfolios.count();
  const [
    matchPace,
    equity,
    subscriptions,
    cardInterest,
    shopSaving,
    policies,
    owned,
    feed,
    books,
    split,
    draft,
    goals,
    plan,
    lastClose,
    taxAside,
  ] = await Promise.all([
    loadMatchPace(userId, { client, now }),
    hasStock ? loadEquityTax(userId, { client, now }) : null,
    subscriptionYear(userId, { client, now }),
    loadCardInterest(userId, { client, now }),
    import("@/lib/insurance/shop").then((m) => m.openShopSavingCents(userId, { client, now })),
    listPolicies(userId, { client }),
    db.ownedAssets.findMany({ select: { valueCents: true } }),
    disasterFeedFor(userId, { client }),
    // Spec step 238: what the daily books check left open.
    openBooks(userId, { client }),
    // Spec step 242: whether the household chose how bills split.
    scopedFor(userId, client).householdMembers.findUnique({
      where: { userId },
      select: { household: { select: { splitSetAt: true } } },
    }),
    latestDraftCheck(userId, { client }),
    // Spec step 241: the goals, and the year plan as last kept (not worked out again here).
    listGoals(userId, { client, now }),
    db.yearPlans.findFirst({ orderBy: { startMonth: "desc" }, select: { months: true } }),
    // Spec step 244: last month's close, if it's begun.
    db.monthCloses.findFirst({
      where: { month: previousMonthOf(today) },
      select: { status: true },
    }),
    // The tax left to cover, as Safe to spend holds it back.
    taxSetAsideForDetector(userId, { client, now }),
  ]);
  const month = today.slice(0, 7);
  const planMonths = Array.isArray(plan?.months)
    ? (plan.months as unknown as Parameters<typeof roomFromPlan>[0])
    : [];
  return {
    matchPace,
    rsuGap: equity ? equity.rsuGap : null,
    taxSetAside: taxAside ?? undefined,
    subscriptions,
    // A card whose balance or rate isn't known goes by its interest charges seen, as the report
    // does (debugger 10-30: a statement-file card charging interest read $0 a year, so the dock
    // and the Loans area never said what the report's top card did).
    cardInterestYearCents: cardInterest.available ? cardInterest.interestYearCents : null,
    cardInterestUnknownCards: cardInterest.available ? cardInterest.unknownCardIds : [],
    insuranceShopSavingCents: shopSaving,
    lastCloseStatus: (lastClose?.status === "closed" || lastClose?.status === "waiting"
      ? lastClose.status
      : null) as "closed" | "waiting" | null,
    books: books.open.map((o) => ({ kind: o.kind, words: o.words, accountId: o.accountId })),
    // What they own by its value (a home, a car), for the net worth an umbrella protects.
    ownedValueCents: owned.reduce((sum, o) => sum + o.valueCents, 0),
    splitChosen: split?.household.splitSetAt != null,
    goals: goals.flatMap((g) => tradeGoalOf(g) ?? []),
    goalRoomCents: planMonths.some((m) => m.month === month)
      ? roomFromPlan(planMonths, month)[0]
      : null,
    coverPolicies: policies
      .filter((p) => p.status === "active" || p.status === "pending")
      .map((p) => ({
        id: p.id,
        kind: p.kind,
        status: p.status,
        deductibleCents: p.deductibleCents,
        coverage: p.coverage,
      })),
    // Spec step 270: the disaster relief declared where they might live (none without a feed).
    disasterRelief: feed ? await feed.declarations() : [],
    // Spec step 272: the latest checked draft return.
    draftReturn: draft,
    // Taxes QA: what an HSA's bank reports going into it this year.
    hsaContributions: await hsaContributionsOf(db, today),
    hasPracticePortfolio: practice > 0,
  };
}

// A health policy's terms when the plan is a coinsurance plan with a known deductible.
function healthPlanOf(
  policy: { carrier: string; deductibleCents: number | null; coverage: unknown } | null,
): ProfileInput["healthPlan"] {
  const c = (policy?.coverage ?? {}) as Record<string, unknown>;
  if (!policy || policy.deductibleCents === null || typeof c.coinsurance !== "number") return null;
  return {
    label: `${policy.carrier} plan`,
    deductibleCents: policy.deductibleCents,
    outOfPocketMaxCents: typeof c.outOfPocketMax === "number" ? c.outOfPocketMax : null,
    coinsurance: c.coinsurance,
  };
}

// This year's contributions on the person's HSA accounts, as the bank reports them on the
// account (taxes QA). Null without an HSA.
async function hsaContributionsOf(db: ReturnType<typeof scopedFor>, today: string) {
  const hsas = await db.accounts.findMany({ where: { subtype: "hsa" }, select: { id: true } });
  if (hsas.length === 0) return null;
  const rows = await db.investmentTransactions.findMany({
    where: {
      accountId: { in: hsas.map((a) => a.id) },
      subtype: "contribution",
      date: {
        gte: new Date(`${today.slice(0, 4)}-01-01T00:00:00Z`),
        lte: new Date(`${today}T00:00:00Z`),
      },
    },
    select: { amountCents: true },
  });
  return { cents: rows.reduce((s, r) => s + Math.abs(r.amountCents), 0), count: rows.length };
}
const previousMonthOf = (today: string) =>
  new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1))
    .toISOString()
    .slice(0, 7);

export async function loadProfile(userId: string, options: Options = {}): Promise<Profile> {
  return buildProfile(await loadProfileInput(userId, options));
}

export class ProfileError extends Error {}

// Checks a typed answer against the fact's kind. Throws ProfileError with a plain message.
export function parseAnswer(key: string, raw: string): string | number | boolean {
  const spec = factSpec(key);
  if (!spec || !spec.correctable) throw new ProfileError("That one can't be changed here.");
  const text = raw.trim();
  if (text === "") throw new ProfileError("Type an answer first.");
  switch (spec.kind) {
    case "boolean":
      if (/^(yes|true|y)$/i.test(text)) return true;
      if (/^(no|false|n)$/i.test(text)) return false;
      throw new ProfileError("Answer yes or no.");
    case "choice": {
      const choice = text.toLowerCase();
      if (spec.choices?.includes(choice)) return choice;
      throw new ProfileError(`Pick one of: ${spec.choices?.join(", ")}.`);
    }
    case "number":
    case "cents": {
      const n = Number(text.replace(/[$,]/g, ""));
      if (!Number.isFinite(n) || n < 0) throw new ProfileError("Type a number.");
      return spec.kind === "cents" ? Math.round(n * 100) : Math.round(n);
    }
    default:
      return text.slice(0, 120);
  }
}

const say = (key: string, value: string | number | boolean) => {
  const spec = factSpec(key)!;
  if (typeof value === "boolean") return value ? "yes" : "no";
  return spec.kind === "cents" ? dollars(Number(value)) : factWords(key, value);
};

// The person corrects a fact. It is saved as theirs (a "told" fact at 100%), and written to
// the older answer it replaces, so every reader agrees.
export async function correctFact(
  userId: string,
  key: string,
  raw: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<void> {
  const value = parseAnswer(key, raw);
  const spec = factSpec(key)!;
  // The cards follow the answer at once: the scan runs after the reply, when the answer is saved.
  await rescanAfterAnswer(userId, { client, now });
  // How they file: saved with the time it was said and mirrored into the tax profile (below), so
  // the card, the Taxes page, the estimate and the chat read one answer (src/lib/filing-status.ts).
  if (key === "filing_status" && typeof value === "string" && isFilingStatus(value)) {
    await saveToldFiling(userId, value, { client, now });
    await mirrorFilingToProfile(userId, value, { client, whileTold: true });
    await syncRecord(userId, { client, now });
    return;
  }
  await savePreference(
    userId,
    {
      kind: "fact",
      key: `${PREF_PREFIX}${key}`,
      value: { value },
      label: `${spec.label}: ${say(key, value)}`,
    },
    { client },
  );
  await markPrimerStale(userId, { client });
  if (key === "housing" && (value === "own" || value === "rent")) {
    await scopedFor(userId, client).insuranceProfiles.upsert({
      where: { userId },
      create: { userId, housing: value },
      update: { housing: value },
    });
  }
  if (key === "age" && typeof value === "number") {
    await scopedFor(userId, client).investorProfiles.upsert({
      where: { userId },
      create: { userId, age: value, ageOn: now },
      update: { age: value, ageOn: now },
    });
  }
  if (key === "has_children" && typeof value === "boolean") {
    const existing = await scopedFor(userId, client).taxProfiles.findUnique({
      where: { userId },
      select: { childrenUnder17: true, answered: true },
    });
    const answered = [...new Set([...(existing?.answered ?? []), "dependants"])];
    const children = value ? Math.max(existing?.childrenUnder17 ?? 0, 1) : 0;
    await scopedFor(userId, client).taxProfiles.upsert({
      where: { userId },
      create: { userId, childrenUnder17: children, answered },
      update: { childrenUnder17: children, answered },
    });
  }
  // The household's tax record gets the same answer (src/lib/tax-facts/).
  await syncRecord(userId, { client, now });
}

// Takes a correction back, so Jane goes back to what it sees.
export async function clearCorrection(
  userId: string,
  key: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<boolean> {
  await rescanAfterAnswer(userId, { client });
  const row = await scopedFor(userId, client).janePreferences.findFirst({
    where: { kind: "fact", key: `${PREF_PREFIX}${key}` },
    select: { id: true },
  });
  // Deleting the preference takes the copy of it in another table back too, in the same transaction
  // (src/lib/told-mirrors.ts), so Jane goes back to what it sees and not to what they took back.
  const gone = row ? await deletePreference(userId, row.id, { client }) : false;
  if (gone) await markPrimerStale(userId, { client });
  // Whether or not there was a correction to delete just now: taking it back again finishes the
  // record's cleanup if an earlier try stopped half way. Every row of the answer goes for good.
  await forgetToldRecord(userId, key, { client, now });
  return gone;
}

// How a fact reads aloud.
export function sayFact(key: FactKey, value: string | number | boolean | null): string {
  if (value === null) return "not known yet";
  return say(key, value);
}

// What a bill finding's card says beside its figure: the bill, its month and the typical top, or
// that it's a medical bill checked against a plan, once and not a yearly rate.
function billEvidence(type: string, evidence: unknown) {
  if (type !== "bill_negotiation" || !evidence || typeof evidence !== "object") return {};
  const e = evidence as Record<string, unknown>;
  if (e.dispute === true) return { dispute: true };
  return typeof e.merchant === "string" &&
    typeof e.monthlyCents === "number" &&
    typeof e.typicalHighCents === "number"
    ? {
        bill: {
          merchant: e.merchant,
          monthlyCents: e.monthlyCents,
          typicalHighCents: e.typicalHighCents,
        },
      }
    : {};
}

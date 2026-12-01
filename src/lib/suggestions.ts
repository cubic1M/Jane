import { bandCeiling } from "@/lib/report-state";
import { landing } from "@/lib/area-pages/landing";
import { STRATEGIST_CAPABILITY, STRATEGIST_IDEA_DAYS, STRATEGIST_TOPIC } from "@/config/strategist";
import { promisesHiddenPage } from "@/config/hidden-pages";
import { ADVICE_TOPICS, rankValue } from "@/config/suggestions";
import { tellsThemToAct } from "@/lib/real-account-text";
import { runDetectors } from "@/detectors";
import { CARD_CHECK_MODE } from "@/config/detection";
import {
  checkCodeOf,
  checkSuggestion,
  checkSuggestions,
  savesMoreThanTheyPay,
} from "@/detectors/check";
import { isSilent, suggestionCardId } from "@/config/card-status";
import { cardsOff, holdBack } from "@/lib/card-switch";
import { recordOpsEvent } from "@/lib/ops-alerts";
import type { MarketPrices, Suggestion } from "@/detectors/contract";
import { liveOffers } from "@/lib/offers/catalog";
import { ideaShortForms } from "@/detectors/helpers";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { adviceMode } from "@/lib/advice-mode";
import { track } from "@/lib/analytics";
import { db as defaultClient } from "@/lib/db";
import { scopedFor } from "@/lib/db-scoped";
import { log } from "@/lib/log";
import { loadProfileInput } from "@/lib/profile";
import { answeredTopics, recordAnswer, recordOpened, recordShown } from "@/lib/outcomes";
import { loadKindStats } from "@/lib/learning";
import { scrub } from "@/lib/scrub";
import { resultsByKind } from "@/lib/worked";
import { buildProfile, type Profile, type ProfileInput } from "@/profile/build";
import { learnFromAnswer, learnFromData } from "@/lib/memory/learn";
import {
  byRank,
  mergeOverlaps,
  peopleLine,
  pickForToday,
  rankSuggestions,
  type TopicHistory,
} from "@/planning/suggestion-rank";
import { DAY_MS, isoDay as dayOf } from "@/lib/dates";
import { picksSince } from "@/lib/picks-since";
import { todayOf } from "@/lib/today";
import { recordTaxFindings } from "@/lib/tax-findings";
import { withReadCache } from "@/lib/read-cache";
import { suggestionCard } from "@/lib/jane-agent/sources/suggestions";

// The nightly scan (spec step 255): every detector for one person, ranked by dollars x
// confidence x urgency and adjusted by what they have said yes and no to (step 207). Only the
// top few reach them a day (step 147's budget); the rest wait and are ranked again tomorrow.
// Nothing is shown again after a no. Detectors are pure (src/detectors); this is the one place
// that reads the person, runs them and keeps the result.

type Options = { client?: PrismaClient; now?: Date };

export type OfferedSuggestion = {
  id: string;
  // The person's day the scan chose it on (YYYY-MM-DD).
  chosenOn: string;
  key: string;
  topic: string;
  title: string;
  // The short forms (docs/detectors.md); the title and why for rows from before they existed.
  headline: string;
  short: string;
  why: string;
  worthCents: number;
  worthKind: string;
  confidencePercent: number;
  confidenceReason: string;
  actionLabel: string;
  actionHref: string;
  // A strategist idea (step 256) ends in the buttons of every suggestion it combines.
  more: { label: string; href: string }[];
  // Whether it is a recommendation on investments, taxes, insurance or loans (demo advice).
  advice: boolean;
  // The learning loop, for More details: "People acted on this 7 of 10 times it was shown."
  people?: string;
};

export type ScanResult = { fired: number; selected: string[] };

// Every detector for one person, tonight: what applies to them and what Jane may show them
// (no recommendations on investments, taxes, insurance or loans outside demo advice mode).
// Every detector, over the same facts read once (src/lib/read-cache.ts).
export async function detectFor(
  userId: string,
  options: Options = {},
): Promise<{
  suggestions: Suggestion[];
  advice: boolean;
  today: string;
  profile: Profile;
  input: ProfileInput;
}> {
  return withReadCache(options.client ?? defaultClient, (client) =>
    detectForWork(userId, { ...options, client }),
  );
}

async function detectForWork(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<{
  suggestions: Suggestion[];
  advice: boolean;
  today: string;
  profile: Profile;
  input: ProfileInput;
}> {
  const [input, advice, market] = await Promise.all([
    loadProfileInput(userId, { client, now }),
    adviceMode(userId, { client }),
    marketPrices({ client, now }),
  ]);
  const profile = buildProfile(input);
  const suggestions = runDetectors(
    { profile, data: input, market, advice },
    undefined,
    (d, error) =>
      log.error("Detector failed", {
        userId,
        detector: `${d.capability}:${d.topic}`,
        error: scrub(String(error)),
      }),
  )
    .filter((s) => advice || forRealAccount(s))
    .map((s) => inReportsBand(s, input));
  // Gate 2 (findings gates): a card whose claim fails its own re-check is not shown, and is counted
  // (the card's capability and topic, nothing else).
  const { kept, dropped } = checkSuggestions(input, suggestions);
  for (const d of dropped) {
    await recordOpsEvent("card_check_failed", {
      code: checkCodeOf(d.suggestion),
      userId,
      client,
      now,
    });
  }
  // Silent first, and held back by hand (gate 4): a card type registered as silent, or held back by a
  // person's row, is computed (and counted if silent) but not offered.
  const live = await holdBack(kept, suggestionCardId, await cardsOff(client), {
    client,
    now,
    userId,
  });
  return { suggestions: forTheBeta(live), advice, today: input.today, profile, input };
}

// A suggestion the report has one finding for says the report's % for it: its own, kept inside
// that finding's level, as the report's line does (findingSure; gate B: a trial stored "low" read
// 85% sure in the dock and under 50% on the report).
function inReportsBand(s: Suggestion, input: ProfileInput): Suggestion {
  const same = (input.findings ?? []).filter((f) => f.type === s.topic);
  if (same.length !== 1) return s;
  const ceiling = bandCeiling(same[0].confidence);
  return s.confidence.percent <= ceiling
    ? s
    : { ...s, confidence: { ...s.confidence, percent: ceiling } };
}

// What a real account may see: no advice topic, and no card telling them what to do with their
// money, whichever topic its author filed it under (src/lib/real-account-text.ts).
// Today's plan prices for the detectors (src/detectors/contract.ts MarketPrices): the catalog's
// live ones. A catalog that can't be read leaves the detectors on their typical prices.
async function marketPrices({ client, now }: { client: PrismaClient; now: Date }) {
  const offers = await liveOffers({ client, now, kind: "plan_price" }).catch(() => null);
  if (!offers) return undefined;
  return {
    plans: offers.flatMap((o) => {
      const plan = o.key.endsWith(".student")
        ? "student"
        : o.key.endsWith(".individual")
          ? "individual"
          : null;
      return plan && o.merchantKey && o.valueCents !== null
        ? [
            {
              merchantKey: o.merchantKey,
              plan,
              cents: o.valueCents,
              checkedAt: o.checkedAt.toISOString(),
              sourceUrl: o.sourceUrl,
            },
          ]
        : [];
    }),
  } satisfies MarketPrices;
}

export function forRealAccount(
  s: Pick<Suggestion, "title" | "headline" | "short" | "why"> & { topic: string },
): boolean {
  return (
    !(ADVICE_TOPICS as readonly string[]).includes(s.topic) &&
    ![s.title, s.headline, s.short, s.why].some(tellsThemToAct)
  );
}

// What the closed beta may show: none whose button promises a task on a page it hides
// (src/config/hidden-pages.ts), for as long as the page is hidden. Not fired, so the scan marks
// one already stored "gone", and the dock, the chat's cards, Home and the area pages leave it
// out; it comes back when its page does.
export function forTheBeta<T extends Pick<Suggestion, "action" | "more">>(suggestions: T[]): T[] {
  return suggestions.filter(
    (s) => !promisesHiddenPage(s.action) && !(s.more ?? []).some(promisesHiddenPage),
  );
}

export const isIdea = (key: string) => key.startsWith(`${STRATEGIST_CAPABILITY}:`);
export const partsOfIdea = (key: string) => key.slice(STRATEGIST_CAPABILITY.length + 1).split("+");

// Strategist ideas (step 256) still open and still resting on suggestions that fire tonight,
// as suggestions again: their confidence is the weakest of those parts', as tonight stands.
function openIdeas(
  existing: readonly {
    key: string;
    title: string;
    why: string;
    worthCents: number;
    worthKind: string;
    urgency: string;
    status: string;
    lastSeenAt: Date;
  }[],
  fired: ReadonlyMap<string, Suggestion>,
  now: Date,
): Suggestion[] {
  return existing.flatMap((e) => {
    if (!isIdea(e.key) || (e.status !== "waiting" && e.status !== "selected")) return [];
    if (now.getTime() - e.lastSeenAt.getTime() > STRATEGIST_IDEA_DAYS * DAY_MS) return [];
    const parts = partsOfIdea(e.key).map((id) => fired.get(id));
    if (parts.some((p) => !p)) return [];
    const have = parts as Suggestion[];
    const weakest = have.reduce((a, b) => (b.confidence.percent < a.confidence.percent ? b : a));
    return [
      {
        id: e.key,
        capability: STRATEGIST_CAPABILITY,
        topic: STRATEGIST_TOPIC,
        title: e.title,
        ...ideaShortForms(e.title, e.why),
        worthCents: e.worthCents,
        worthKind: e.worthKind as Suggestion["worthKind"],
        confidence: {
          percent: weakest.confidence.percent,
          reason: `the weakest part of this idea: ${weakest.confidence.reason}`,
        },
        urgency: e.urgency as Suggestion["urgency"],
        why: e.why,
        action: have[0].action,
        more: have.slice(1).map((p) => p.action),
        parts: have.map((p) => p.id),
        rankCents: have.reduce((s, p) => s + rankValue(p.topic, p.worthKind, p.worthCents), 0),
      },
    ];
  });
}

// The nightly scan runs every detector over the same facts: one read each (src/lib/read-cache.ts).
// `learn: false` skips adding what the scan saw to What Jane knows (a rescan after an answer: the
// person has just deleted or corrected memory, and the nightly scan learns from the data again).
type ScanOptions = Options & { learn?: boolean };
export async function scanSuggestions(
  userId: string,
  options: ScanOptions = {},
): Promise<ScanResult> {
  return withReadCache(options.client ?? defaultClient, (client) =>
    scanSuggestionsWork(userId, { ...options, client }),
  );
}

// Today's picks split into those that still fire and those that stopped (ideas are checked
// by the full scan, so they stay).
export function stillChosen<T extends { key: string }>(
  chosen: readonly T[],
  firing: ReadonlySet<string>,
): { keep: T[]; outdated: T[] } {
  const outdated = chosen.filter((c) => !isIdea(c.key) && !firing.has(c.key));
  return { keep: chosen.filter((c) => !outdated.includes(c)), outdated };
}

// Today's picks that still fire take the new figures, and so does the chat message each was
// offered in (overnight upload QA: idle cash said "$548/yr" from the checking file alone and
// kept saying it after the card's spending made it $473). Their place and status don't change.
// A suggestion's stored fields, as tonight's scan found it.
function suggestionData(s: Suggestion, score: number, now: Date) {
  return {
    capability: s.capability,
    topic: s.topic,
    title: s.title,
    headline: s.headline,
    short: s.short,
    worthCents: s.worthCents,
    worthKind: s.worthKind,
    confidencePercent: s.confidence.percent,
    confidenceReason: s.confidence.reason,
    urgency: s.urgency,
    why: s.why,
    actionLabel: s.action.label,
    // A bare area link opens the suggestion's own node on that area's tree.
    actionHref: landing(s.action.href, { key: s.id, topic: s.topic }),
    score,
    lastSeenAt: now,
    // What later transactions should show if the person acts (the verified savings record).
    watch: s.watch ? (s.watch as unknown as Prisma.InputJsonObject) : Prisma.DbNull,
  };
}

async function refreshFigures(
  userId: string,
  keep: readonly { id: string; key: string }[],
  found: readonly Suggestion[],
  { client, now }: { client: PrismaClient; now: Date },
): Promise<void> {
  const db = scopedFor(userId, client);
  const byId = new Map(found.map((f) => [f.id, f]));
  for (const pick of keep) {
    const s = byId.get(pick.key);
    if (!s || isIdea(pick.key)) continue;
    await db.suggestions.updateMany({
      where: { id: pick.id },
      data: {
        title: s.title,
        headline: s.headline,
        short: s.short,
        worthCents: s.worthCents,
        worthKind: s.worthKind,
        confidencePercent: s.confidence.percent,
        confidenceReason: s.confidence.reason,
        urgency: s.urgency,
        why: s.why,
        lastSeenAt: now,
      },
    });
    const body = suggestionCard({
      headline: s.headline,
      short: s.short,
      confidencePercent: s.confidence.percent,
      confidenceReason: s.confidence.reason,
    } as OfferedSuggestion).join("\n");
    const open = await db.janeMessages.findMany({
      where: { status: "open", refs: { path: ["suggestion"], equals: pick.key } },
      select: { id: true, body: true, refs: true },
    });
    for (const m of open) {
      if (m.body === body) continue;
      await db.janeMessages.updateMany({
        where: { id: m.id, status: "open" },
        data: {
          body,
          refs: { ...(m.refs as Prisma.JsonObject), suggestionWhy: s.why },
        },
      });
    }
  }
}

async function scanSuggestionsWork(
  userId: string,
  { client = defaultClient, now = new Date(), learn = true }: ScanOptions = {},
): Promise<ScanResult> {
  const db = scopedFor(userId, client);
  // The person's day, not UTC's (debug 3, 11-16: at 4pm in Los Angeles a scan chose tomorrow's
  // picks, dated a day after their brief, and "Not now" woke them a day apart).
  const today = await todayOf(userId, { client, now });
  const [{ suggestions: detected, advice, profile, input }, stored, answered] = await Promise.all([
    detectFor(userId, { client, now }),
    db.suggestions.findMany(),
    answeredTopics(userId, client),
  ]);
  // A card that took a year in its id (taxes:education_credit became taxes:education_credit:2026,
  // step T14) is the same card: an answer to the old one counts for the new, so a person who said yes
  // or no to it is not asked again, in any year.
  const answeredKeys = new Set(
    stored.filter((e) => e.status === "yes" || e.status === "no").map((e) => e.key),
  );
  const answeredBeforeYear = (id: string) => {
    const unyeared = id.replace(/:\d{4}$/, "");
    return unyeared !== id && answeredKeys.has(unyeared);
  };
  const found = detected.filter((s) => !answered.has(s.topic) && !answeredBeforeYear(s.id));
  // What the tax rule engine found is kept (tax roadmap T12): the verdicts, and which of them are
  // out as a card now. It never fails the scan.
  await recordTaxFindings(userId, input.taxHouseholds, new Set(found.map((s) => s.id)), {
    client,
    now,
    taxFigures: input.taxFigures,
  });
  // What the scan saw is evidence for what Jane knows about the person (src/lib/memory/).
  if (learn) await learnFromData(userId, profile, input, { client, now });
  // Advice offered while the person was in demo advice mode must not outlive it: once a real
  // account is added, those rows go, answered or not (they would show as recommendations).
  // Rows of the removed practice ideas (topics "practice_…", lean cut 3) count too: never shown.
  const isAdviceRow = (topic: string) =>
    (ADVICE_TOPICS as readonly string[]).includes(topic) || topic.startsWith("practice_");
  if (!advice && stored.some((e) => isAdviceRow(e.topic))) {
    await scopedFor(userId, client).suggestions.deleteMany({
      where: {
        userId,
        OR: [{ topic: { in: [...ADVICE_TOPICS] } }, { topic: { startsWith: "practice_" } }],
      },
    });
  }
  const existing = advice ? stored : stored.filter((e) => !isAdviceRow(e.topic));
  const byKey = new Map(existing.map((e) => [e.key, e]));

  // Already chosen for today: the scan is safe to run twice. But a pick that no longer fires
  // goes, even the same day: a second upload can show the car is insured after all (import QA:
  // "Check your car is insured" stayed on top after the insurance payments came in).
  const chosen = existing.filter(
    (e) => e.selectedOn && dayOf(e.selectedOn) === today && e.status === "selected",
  );
  if (chosen.length > 0) {
    const firing = new Set(found.map((f) => f.id));
    // An idea kept from before is held to the outflow ceiling too (its worth is the sum of its parts').
    const tooMuch = (e: { key: string; worthKind: string; worthCents: number }) =>
      CARD_CHECK_MODE === "hold" &&
      isIdea(e.key) &&
      e.worthKind === "saves" &&
      savesMoreThanTheyPay(e.worthCents, input);
    const first = stillChosen(chosen, firing);
    const keep = first.keep.filter((e) => !tooMuch(e));
    const outdated = [...first.outdated, ...first.keep.filter(tooMuch)];
    // What's waiting shows on the area pages today too, so it's kept just as current (debugger
    // 11-04: "$4,019 a month" from the first file, all day, beside "$4,788" from the second).
    const waitingNow = stillChosen(
      existing.filter((e) => e.status === "waiting"),
      firing,
    );
    const waiting = {
      keep: waitingNow.keep.filter((e) => !tooMuch(e)),
      outdated: [...waitingNow.outdated, ...waitingNow.keep.filter(tooMuch)],
    };
    const stale = [...outdated, ...waiting.outdated];
    if (stale.length > 0) {
      await db.suggestions.updateMany({
        where: { id: { in: stale.map((e) => e.id) } },
        data: { status: "gone" },
      });
    }
    await refreshFigures(userId, [...keep, ...waiting.keep], found, { client, now });
    // What fires for the first time today (a second file, or a scan that ran mid-import) is
    // stored as waiting, so the area pages and the report's tree have it today, not tomorrow
    // (debugger 10-31: a card's interest was the report's top card while Loans said "All
    // good"). Today's picks stay; tomorrow's scan ranks it with the rest.
    // One that had gone (it stopped firing) and fires again comes back as waiting too (review
    // 10-31). Rows another scan created a moment ago are skipped, not an error: scans run from
    // uploads, syncs and the agent at once.
    await scopedFor(userId, client).suggestions.createMany({
      data: found
        .filter((s) => !byKey.has(s.id))
        .map((s) => ({
          userId,
          key: s.id,
          ...suggestionData(s, 0, now),
          status: "waiting" as const,
        })),
      skipDuplicates: true,
    });
    for (const s of found) {
      if (byKey.get(s.id)?.status !== "gone") continue;
      await db.suggestions.updateMany({
        where: { key: s.id, status: "gone" },
        data: { ...suggestionData(s, 0, now), status: "waiting" },
      });
    }
    return { fired: found.length, selected: keep.map((c) => c.key) };
  }

  const history: Record<string, { yes: number; no: number }> = {};
  for (const e of existing) {
    if (e.status !== "yes" && e.status !== "no") continue;
    const h = (history[e.topic] ??= { yes: 0, no: 0 });
    if (e.status === "yes") h.yes += 1;
    else h.no += 1;
  }
  const [results, kinds] = await Promise.all([
    resultsByKind(userId, { client, now }),
    // The learning loop: what everyone did with each kind.
    loadKindStats({ client }),
  ]);

  // Never again after an answer; not again for a while after it was offered and left alone.
  const blocked = new Set<string>();
  for (const e of existing) {
    if (e.status === "yes" || e.status === "no") blocked.add(e.key);
    else if (e.selectedOn && e.selectedOn >= picksSince(today)) {
      blocked.add(e.key);
    }
  }
  // A strategist idea's worth is the sum of its parts', so it is held to the same re-check as a card
  // (src/detectors/check.ts): two parts that each pass can add up to more than the person pays out.
  const ideasNow = openIdeas(existing, new Map(found.map((s) => [s.id, s])), now);
  const ideas: Suggestion[] = [];
  for (const idea of ideasNow) {
    if (checkSuggestion(idea, input).ok) ideas.push(idea);
    else {
      await recordOpsEvent("card_check_failed", {
        code: checkCodeOf(idea),
        userId,
        client,
        now,
      });
      // In "report" mode the idea is kept; in "hold" mode it is left out.
      if (CARD_CHECK_MODE === "report") ideas.push(idea);
    }
  }
  const ranked = mergeOverlaps(
    rankSuggestions([...found, ...ideas], {
      history: history as TopicHistory,
      results,
      blocked,
      kinds,
    }),
  );
  const picked = pickForToday(ranked);
  const pickedIds = new Set(picked.map((r) => r.suggestion.id));
  const scores = new Map(ranked.map((r) => [r.suggestion.id, r.score]));

  for (const s of found) {
    const data = suggestionData(s, scores.get(s.id) ?? 0, now);
    const have = byKey.get(s.id);
    const answered = have?.status === "yes" || have?.status === "no";
    const selected = pickedIds.has(s.id);
    await scopedFor(userId, client).suggestions.upsert({
      where: { userId_key: { userId, key: s.id } },
      create: {
        userId,
        key: s.id,
        ...data,
        status: selected ? "selected" : "waiting",
        selectedOn: selected ? new Date(today) : null,
      },
      update: {
        ...data,
        ...(answered
          ? { status: have!.status }
          : selected
            ? { status: "selected", selectedOn: new Date(today) }
            : { status: "waiting" }),
      },
    });
  }
  // Ideas keep their own text; only whether they were picked, and their score, change.
  for (const idea of ideas) {
    const selected = pickedIds.has(idea.id);
    await db.suggestions.updateMany({
      where: { key: idea.id },
      data: {
        score: scores.get(idea.id) ?? 0,
        confidencePercent: idea.confidence.percent,
        confidenceReason: idea.confidence.reason,
        ...(selected ? { status: "selected", selectedOn: new Date(today) } : { status: "waiting" }),
      },
    });
  }
  // What stopped applying is gone (unless the person already answered it); an idea goes
  // when a suggestion it rests on does, or when it gets old.
  const firedKeys = new Set(found.map((s) => s.id));
  const liveIdeas = new Set(ideas.map((i) => i.id));
  const stale = existing.filter(
    (e) =>
      (e.status === "waiting" || e.status === "selected") &&
      (isIdea(e.key) ? !liveIdeas.has(e.key) : !firedKeys.has(e.key)),
  );
  if (stale.length > 0) {
    await db.suggestions.updateMany({
      where: { id: { in: stale.map((e) => e.id) } },
      data: { status: "gone" },
    });
  }
  // The day's picks reach the person: the verified savings record starts here.
  await recordShown(
    userId,
    picked.map(({ suggestion: p }) => ({
      key: p.id,
      capability: p.capability,
      topic: p.topic,
      title: p.title,
      worthCents: p.worthCents,
      worthKind: p.worthKind,
      confidencePercent: p.confidence.percent,
      watch: p.watch ?? null,
    })),
    { client, now },
  );
  return { fired: found.length, selected: [...pickedIds] };
}

// The last scan's picks and not answered, for the chat to offer. Not today's in UTC: the nightly
// scan runs at 10:00 UTC and only for linked banks, so "today's" was nothing from 5pm in Los
// Angeles until then, and for good after an upload. They last until they could be chosen again.
export async function offeredToday(
  userId: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<OfferedSuggestion[]> {
  const db = scopedFor(userId, client);
  const today = await todayOf(userId, { client, now });
  const latest = await db.suggestions.findFirst({
    where: { selectedOn: { gte: picksSince(today) } },
    orderBy: { selectedOn: "desc" },
    select: { selectedOn: true },
  });
  // A card type held back by hand, or registered silent, is not offered even if tonight's
  // scan chose it before the switch (gate 4).
  const off = await cardsOff(client);
  const rows = (
    latest?.selectedOn
      ? await db.suggestions.findMany({
          where: { status: "selected", selectedOn: latest.selectedOn },
        })
      : []
  )
    .filter((r) => {
      const id = suggestionCardId(r);
      return !off.has(id) && !isSilent(id);
    })
    .sort((a, b) => byRank({ ...a, id: a.key }, { ...b, id: b.key }));
  // An idea's buttons are those of the suggestions it combines.
  const partKeys = rows.filter((r) => isIdea(r.key)).flatMap((r) => partsOfIdea(r.key));
  const parts =
    partKeys.length > 0
      ? await scopedFor(userId, client).suggestions.findMany({
          where: { key: { in: partKeys } },
          select: { key: true, topic: true, actionLabel: true, actionHref: true },
        })
      : [];
  const partOf = new Map(parts.map((p) => [p.key, p]));
  const [kinds, advice] = await Promise.all([
    loadKindStats({ client }),
    adviceMode(userId, { client }),
  ]);
  const offered = rows.map((r) => {
    const mine = isIdea(r.key) ? partsOfIdea(r.key).flatMap((k) => partOf.get(k) ?? []) : [];
    const topics = mine.length > 0 ? mine.map((p) => p.topic) : [r.topic];
    return {
      id: r.id,
      key: r.key,
      chosenOn: dayOf(r.selectedOn ?? now),
      topic: r.topic,
      title: r.title,
      headline: r.headline || r.title,
      short: r.short || r.why,
      why: r.why,
      worthCents: r.worthCents,
      worthKind: r.worthKind,
      confidencePercent: r.confidencePercent,
      confidenceReason: r.confidenceReason,
      actionLabel: mine[0]?.actionLabel ?? r.actionLabel,
      // Landed again as shown, so one stored before a page was hidden (src/config/hidden-pages.ts)
      // opens its area page instead.
      actionHref: landing(mine[0]?.actionHref ?? r.actionHref, { key: r.key, topic: r.topic }),
      more: mine.slice(1).map((p) => ({ label: p.actionLabel, href: landing(p.actionHref) })),
      advice: topics.some((t) => (ADVICE_TOPICS as readonly string[]).includes(t)),
      ...(peopleLine(r.topic, kinds) ? { people: peopleLine(r.topic, kinds)! } : {}),
    };
  });
  // The scan removes what was picked in demo advice mode, but until it next runs those rows are
  // still here, and a real account's chat reads them.
  return advice ? offered : offered.filter((s) => !s.advice && forRealAccount(s));
}

export class SuggestionError extends Error {}

// The person's answer. A no is for good: the scan never offers it again.
export async function answerSuggestion(
  userId: string,
  key: string,
  answer: "yes" | "no",
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<{ title: string; actionHref: string }> {
  const db = scopedFor(userId, client);
  const row = await db.suggestions.findFirst({ where: { key } });
  if (!row) throw new SuggestionError("That suggestion isn't there any more.");
  await db.suggestions.updateMany({
    where: { id: row.id },
    data: { status: answer, answeredAt: now },
  });
  await recordAnswer(userId, key, answer, { client, now });
  await learnFromAnswer(
    userId,
    { topic: row.topic, acted: answer === "yes", ref: `suggestion:${key}` },
    { client, now },
  );
  await track(userId, "suggestion_answered", {
    topic: row.topic,
    answer,
    percent: row.confidencePercent,
  });
  return { title: row.title, actionHref: row.actionHref };
}

// The full explanation behind a suggestion's "Why?": its whole title and why, in the person's
// figures, and how sure Jane is with the reason.
export async function explainSuggestion(
  userId: string,
  key: string,
  { client = defaultClient, now = new Date() }: Options = {},
): Promise<string> {
  const row = await scopedFor(userId, client).suggestions.findFirst({ where: { key } });
  if (!row) throw new SuggestionError("That suggestion isn't there any more.");
  await recordOpened(userId, key, { client, now });
  const end = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
  return [
    end(row.title),
    end(row.why),
    `I'm ${row.confidencePercent}% sure, based on ${row.confidenceReason}.`,
  ].join(" ");
}

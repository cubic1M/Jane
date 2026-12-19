import { dayLabel } from "@/lib/day-label";
import Link from "next/link";
import { ShownLink } from "@/components/shown-link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AppHeader, PageLoading } from "@/components/app-header";
import { ViewTracker } from "@/components/view-tracker";
import {
  ACTION_FOR_FINDING,
  CARD_SELECT,
  buildCard,
  cardHash,
  ownAccountWords,
  serviceNames,
} from "@/lib/cards";
import { partnerForUser } from "@/lib/referrals";
import { scopedDb } from "@/lib/db-scoped";
import { UNDO_WINDOW_SECONDS } from "@/lib/decisions";
import { formatCents } from "@/lib/money";
import { requireUser } from "@/lib/session";
import { localDate, timezoneOf } from "@/lib/today";
import { buildKit, hasKit, selfServe } from "@/lib/diy";
import { cancelsFromOwnAccountOnly, companyFacts } from "@/lib/merchants";
import { comparisonFor } from "@/lib/compare";
import { BestOption } from "./best-option";
import { DecisionButtons } from "./decision-buttons";
import { DiyKit } from "./diy-kit";
import { FillSheet } from "@/components/fill-sheet";
import { log } from "@/lib/log";
import { entryFor } from "@/lib/prefill/entry-for";
import { sheetForPage } from "@/lib/prefill/view";
import { conciergeMode } from "@/lib/concierge-mode";
import { savingsLine } from "@/lib/savings-text";
import { policyForMerchant, policyLines } from "@/lib/documents/dates";
import { CHOICE_WORDS } from "@/lib/jane-agent/messages";
import { FROM_PARAM, chatMessageHref } from "@/lib/jane-agent/back-link";
import { CARD_TIGHT } from "@/components/card";
import { findingSureFacts } from "@/lib/finding-sures";
import { findingSure } from "@/lib/report-state";
import { OfferedCard } from "@/components/offered-card";
import { offeredCard } from "@/lib/offered-card";
import { JaneCashJoin } from "@/components/jane-cash-join";
import { onJaneCashWaitlist } from "@/lib/jane-cash/waitlist";

async function Card({
  params,
  searchParams,
}: Pick<PageProps<"/report/[findingId]">, "params" | "searchParams">) {
  const user = await requireUser();
  const { findingId } = await params;
  // One way back, to where the person came from (debugger 11-18: opened from a card in the dock,
  // the page said both "Back to the chat" and "Back to your report"). A page opened from one of
  // Jane's messages carries it (?from=…) and goes back to the chat; any other goes to the report.
  const from = (await searchParams)[FROM_PARAM];
  const fromChat = chatMessageHref(typeof from === "string" ? from : null) !== null;
  const db = await scopedDb();
  const finding = await db.findings.findFirst({
    where: { id: findingId },
    select: { ...CARD_SELECT, status: true, confidence: true },
  });
  if (!finding) notFound();
  if (finding.status === "new") {
    await db.findings.updateMany({
      where: { id: finding.id, status: "new" },
      data: { status: "shown" },
    });
  }
  const card = buildCard(finding, await partnerForUser(user.id, ACTION_FOR_FINDING[finding.type]));
  const fromCash =
    finding.type === "card_interest" ? await offeredCard(user.id, "debt:card_from_cash") : null;
  const open = finding.status === "new" || finding.status === "shown";
  // Spec step 298: an idle-cash card offers the Jane Cash waitlist, in every state of the card.
  const janeCash = finding.type === "idle_cash";
  // How sure Jane is, as /report and the chat's card say it (gate D: this page said nothing), and
  // whether the person is on the Jane Cash waitlist: only read here, the join is its own tap.
  const [sureFacts, sameType, janeCashJoined] = await Promise.all([
    findingSureFacts(db, new Date()),
    db.findings.count({ where: { type: finding.type, status: { in: ["new", "shown"] } } }),
    janeCash ? onJaneCashWaitlist(user.id) : false,
  ]);
  const sure = findingSure(finding, sureFacts.sures, sureFacts.months, Math.max(1, sameType));
  // A do-it-yourself answer shows the kit instead of the buttons.
  const diyDecision = open
    ? null
    : await db.decisions.findFirst({
        where: { findingId: finding.id, choice: "diy", undoneAt: null },
        select: { id: true, diyDoneAt: true, options: true },
      });
  // Read-only mode (src/lib/concierge-mode.ts): for a real account the yes is "Show me how".
  const readOnly = !(await conciergeMode(user.id));
  // A switch picked on a do-it-yourself answer: its sign-up link goes with the steps.
  const picked = (diyDecision?.options ?? null) as {
    switchName?: unknown;
    switchSignUpUrl?: unknown;
  } | null;
  const switchLink =
    picked && typeof picked.switchSignUpUrl === "string" && typeof picked.switchName === "string"
      ? { label: `Sign up for ${picked.switchName}`, url: picked.switchSignUpUrl }
      : null;
  // Options compared for this person, with Jane's pick (spec step 76).
  const comparison = open ? await comparisonFor(finding, { userId: user.id }) : null;
  const merchantName = (finding.evidence as { merchant?: unknown } | null)?.merchant;
  const onlyItsPrice =
    (finding.evidence as { onlyItsPrice?: unknown } | null)?.onlyItsPrice === true;
  // The company's directory row and how its cases usually go, in one lookup.
  const company =
    hasKit(card.actionType) && (open || diyDecision)
      ? await companyFacts(typeof merchantName === "string" ? merchantName : null, {
          actionType: card.actionType,
        })
      : null;
  const outcome = company?.outcome ?? null;
  // Companies that only cancel from the person's own account: said before the yes, and still
  // after it, once the card no longer looks the company up for its kit.
  const services = readOnly ? [] : serviceNames(finding.type, finding.evidence);
  const facts = await Promise.all(services.map((name) => companyFacts(name)));
  const ownAccount = ownAccountWords(
    finding.type,
    card.whatChanges,
    services.filter((_, i) => cancelsFromOwnAccountOnly(facts[i].merchant)),
  );
  // What it shows: for a real account, what they'd do, never "We ...". The hash is the card's.
  // The same once a do-it-yourself yes is in (a sample person's "I'll do it myself" shows the sheet or the
  // kit): the person does it, so the line says what is filled in for them, not that "we" do it.
  const selfMode = readOnly || diyDecision !== null;
  const shown = selfMode
    ? selfServe(card)
    : ownAccount
      ? { ...card, whatChanges: ownAccount.whatChanges }
      : card;
  // The person's own policy from this insurer, if they uploaded one (spec step 68). Shown
  // beside the card, not in it, so the card and its hash stay the same.
  const policy =
    finding.type === "insurance_reshop" && typeof merchantName === "string"
      ? await policyForMerchant(user.id, merchantName)
      : null;
  const fromPolicy = policy ? policyLines(policy) : [];
  // Spec step 86: the answer given (here or in the chat), shown the same in both.
  const answer = open
    ? null
    : await db.decisions.findFirst({
        where: { findingId: finding.id, undoneAt: null },
        orderBy: { createdAt: "desc" },
        select: { choice: true, source: true },
      });
  const kit =
    hasKit(card.actionType) && (open || diyDecision)
      ? buildKit(card.actionType, finding, company?.merchant ?? null)
      : null;
  // The fill sheet where the do-it-yourself kit is (behind PREFILL_SHEET: off for real accounts, on
  // for sample data): an entry for this kind of finding, opened after the person's own Yes. With none,
  // or when it is off, the kit stays as it was; a failed read says so and the kit is still there.
  const entry = entryFor(card);
  const sheet = diyDecision
    ? await sheetForPage(user.id, entry?.id ?? null, finding.id, {}, (error) =>
        log.error("Opening a fill sheet failed", {
          name: error instanceof Error ? error.name : "unknown",
        }),
      )
    : null;

  return (
    <>
      <AppHeader user={user} />
      <ViewTracker event="card_opened" findingId={finding.id} />
      {!fromChat && (
        <Link
          href="/report"
          className="inline-flex min-h-11 items-center self-start text-sm text-zinc-500 hover:underline"
        >
          ‹ Back to your report
        </Link>
      )}

      <article className="flex flex-col gap-6">
        {/* With no lending partner, "Pay off your card from cash" opens its card's interest here
            (/loans/interest): the card's figure and working, while offered (debug 2, 11-22). */}
        <OfferedCard card={fromCash} />
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{card.title}</h1>
          <p className="text-zinc-700 dark:text-zinc-300">{card.explanation}</p>
        </header>

        {comparison && (
          <BestOption
            comparison={comparison}
            keepLabel={ownAccount ? `Cancel instead. ${ownAccount.whatChanges}` : shown.whatChanges}
            approvedWords={ownAccount?.approvedWords}
            findingId={finding.id}
            cardHash={cardHash(card)}
            undoSeconds={UNDO_WINDOW_SECONDS}
            diy={kit !== null}
            readOnly={readOnly}
          />
        )}

        <section className="rounded-xl bg-emerald-50 p-4 dark:bg-emerald-950">
          <h2 className="text-sm font-semibold text-emerald-800 dark:text-emerald-300">
            {comparison
              ? "If you don't switch"
              : selfMode
                ? "If you do it yourself"
                : "What changes if you say yes"}
          </h2>
          <p className="mt-1">{shown.whatChanges}</p>
          <p className="mt-3 text-lg font-semibold">
            {savingsLine(card.findingType, card.annualSavingsCents, finding.evidence)}
          </p>
          <p data-finding-sure="" className="text-sm text-zinc-700 dark:text-zinc-300">
            {sure.percent}% sure: {sure.reason}
          </p>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">
            An estimate from your transactions so far, not a promise.
          </p>
        </section>

        {fromPolicy.length > 0 && (
          <section className={CARD_TIGHT}>
            <h2 className="text-sm font-semibold">From your policy</h2>
            {fromPolicy.map((line) => (
              <p key={line}>{line}</p>
            ))}
            <Link
              href="/documents"
              className="text-sm font-medium text-emerald-700 hover:underline"
            >
              See your policy
            </Link>
          </section>
        )}

        {card.findingType === "card_interest" && (
          <Link href="/debt" className="font-medium text-emerald-700 hover:underline">
            See what paying off your cards could look like
          </Link>
        )}

        <section className="flex flex-col gap-1">
          <h2 className="font-semibold">What you give up</h2>
          <p className="text-zinc-700 dark:text-zinc-300">{card.giveUp}</p>
        </section>

        {card.alternatives.length > 0 && (
          <section className="flex flex-col gap-1">
            <h2 className="font-semibold">Other options</h2>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-zinc-700 dark:text-zinc-300">
              {card.alternatives.map((alternative) => (
                <li key={alternative}>{alternative}</li>
              ))}
            </ul>
          </section>
        )}

        {card.evidence.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">Why we think so</h2>
            <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
              {card.evidence.map((row, i) => (
                <li key={i} className="flex justify-between gap-4 px-4 py-2">
                  <span className="min-w-0 break-words">
                    {row.date && <span className="text-zinc-500">{evidenceDay(row.date)} · </span>}
                    {row.label}
                  </span>
                  {row.amountCents !== null && (
                    <span className="shrink-0 font-medium">{formatCents(row.amountCents)}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {card.referralDisclosure && (
          <p className="text-xs text-zinc-500">{card.referralDisclosure}</p>
        )}

        {open && comparison ? null : open ? (
          <DecisionButtons
            findingId={finding.id}
            cardHash={cardHash(card)}
            undoSeconds={UNDO_WINDOW_SECONDS}
            diy={kit !== null}
            readOnly={readOnly}
            yesLabel={ownAccount?.yesLabel}
            approvedWords={ownAccount?.approvedWords}
            // The title asks a question, so the buttons answer it.
            {...(onlyItsPrice ? { showLabel: "Yes, show me how", noLabel: "No, it isn't" } : {})}
          />
        ) : diyDecision && sheet?.state === "ok" ? (
          <>
            {switchLink && (
              <a
                href={switchLink.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center self-start font-medium underline underline-offset-2 hover:no-underline"
              >
                {switchLink.label} ↗
              </a>
            )}
            <FillSheet result={sheet} />
          </>
        ) : diyDecision && kit ? (
          <>
            {sheet?.state === "failed" && <FillSheet result={sheet} />}
            <DiyKit
              kit={kit}
              switchLink={switchLink}
              usually={outcome?.medianMinutes ?? null}
              decisionId={diyDecision.id}
              // The person's own day (debugger 11-15: UTC's read tomorrow in a US evening).
              doneOn={
                diyDecision.diyDoneAt
                  ? localDate(diyDecision.diyDoneAt, await timezoneOf(user.id))
                  : null
              }
            />
          </>
        ) : (
          <p className="rounded-xl bg-zinc-100 p-4 dark:bg-zinc-900">
            {answer
              ? `You chose: ${CHOICE_WORDS[answer.choice]}${answer.source === "chat" ? ", in the chat" : ""}.`
              : "You've already answered this one."}{" "}
            <ShownLink href="/actions" className="font-medium text-emerald-700 hover:underline">
              See your actions
            </ShownLink>
          </p>
        )}

        {/* At the foot, after the answer whatever it is, away from the best option's rates. Shown
            beside the card, not in it, so the card and its hash stay the same. */}
        {janeCash && <JaneCashJoin from="card" joined={janeCashJoined} />}
      </article>
    </>
  );
}

// An evidence row's day as people read it ("Oct 18, 2026"); anything else as it came.
const evidenceDay = (day: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) ? dayLabel(day, { year: true }) : day;

export default function CardPage({ params, searchParams }: PageProps<"/report/[findingId]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 py-10 sm:px-6 sm:py-12">
      <Suspense fallback={<PageLoading />}>
        <Card params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

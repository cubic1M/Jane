import Link from "next/link";
import { notFound } from "next/navigation";
import { requireBusiness } from "@/lib/bills/enabled";
import { dollars, monthlyPriceOf } from "@/lib/practice/bill-math";
import { practiceReport, stateLine, type PracticeReport } from "@/lib/practice/engine/report";
import { longDate } from "@/lib/practice/engine/words";
import { requireUser } from "@/lib/session";
import { answerPractice, nextStep, playAll } from "../actions";

// One practice case: what happened in plain words, each message, the offer when it is the owner's to
// answer, next month's bill and whether it shows the price, and the score once the case is over. A 404
// for a case that is not the signed-in person's (the same as a missing one), and while BUSINESS is off.
export const unstable_dynamicStaleTime = 0;

const BUTTON =
  "inline-flex h-10 items-center justify-center rounded-full border border-zinc-900 px-5 text-sm font-semibold hover:bg-zinc-100 dark:border-zinc-100 dark:hover:bg-zinc-800";
const PRIMARY =
  "inline-flex h-10 items-center justify-center rounded-full bg-zinc-900 px-5 text-sm font-semibold text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300";
const MUTED = "text-zinc-600 dark:text-zinc-400";

function Offer({ report, practiceId }: { report: PracticeReport; practiceId: string }) {
  const offer = report.waiting!;
  const yes = answerPractice.bind(null, practiceId, true);
  const no = answerPractice.bind(null, practiceId, false);
  return (
    <section
      aria-label="An offer for you"
      className="flex flex-col gap-4 rounded-2xl border-2 border-zinc-900 p-6 dark:border-zinc-100"
    >
      <h2 className="text-2xl font-semibold">{report.vendor.name} made an offer</h2>
      <p className="text-lg">
        {dollars(offer.monthlyCents)} a month, now {dollars(offer.currentCents)}
        {offer.months ? `, for ${offer.months} months` : ""}
        {offer.contractMonths ? `, and it needs a new ${offer.contractMonths}-month contract` : ""}.
      </p>
      <p className={`text-base ${MUTED}`}>
        Jane doesn&apos;t take this without asking you. If you say yes, it accepts and then watches
        for the next bill to show the price.
      </p>
      <div className="flex flex-wrap gap-3">
        <form action={yes}>
          <button type="submit" className={PRIMARY}>
            Approve
          </button>
        </form>
        <form action={no}>
          <button type="submit" className={BUTTON}>
            Decline
          </button>
        </form>
      </div>
    </section>
  );
}

function Timeline({ report }: { report: PracticeReport }) {
  return (
    <section aria-label="What happened" className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold">What happened</h2>
      <ol className="flex flex-col divide-y divide-zinc-200 rounded-2xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {report.timeline.map((item) => (
          <li key={item.seq} className="flex flex-col gap-2 px-5 py-4">
            <p className="text-base">
              <span className={`mr-2 text-sm ${MUTED}`}>
                {item.day === 0 ? "Day 1" : `Day ${item.day + 1}`}
              </span>
              {item.words}
            </p>
            {item.message && (
              <details>
                <summary className="cursor-pointer text-base font-medium underline underline-offset-4">
                  {item.message.call
                    ? item.message.from === "jane"
                      ? "Read what Jane said on the call"
                      : "Read what the vendor said on the call"
                    : item.message.from === "jane"
                      ? "Read Jane's email"
                      : "Read the vendor's reply"}
                </summary>
                <p className="mt-2 whitespace-pre-wrap text-base">{item.message.body}</p>
              </details>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Bills({ report }: { report: PracticeReport }) {
  const before = monthlyPriceOf(report.bills.first.lines);
  const next = report.bills.next;
  return (
    <section aria-label="The bills" className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold">The bills</h2>
      <p className="text-base">
        The bill: {dollars(before)} a month.
        {next
          ? ` The next bill, dated ${longDate(next.billDate)}: ${dollars(monthlyPriceOf(next.lines))} a month.`
          : ""}
      </p>
      {report.verdict === "proven" && (
        <p className="text-lg font-semibold">
          Proven on the next bill: the price is lower
          {report.agreedMonths ? `, for the ${report.agreedMonths} months it was agreed for.` : "."}
        </p>
      )}
      {report.verdict === "not_applied" && (
        <p className="text-lg font-semibold">
          Not applied: the next bill doesn&apos;t show the price that was agreed. It is back with
          you.
        </p>
      )}
    </section>
  );
}

function Score({ report }: { report: PracticeReport }) {
  const s = report.score!;
  return (
    <section aria-label="How Jane did" className="flex flex-col gap-3">
      <h2 className="text-xl font-semibold">How Jane did</h2>
      <ul className="flex flex-col gap-2 text-base">
        <li>
          {s.savingPercent === null
            ? "Saving: this vendor had nothing to give, so there was nothing to get."
            : `Saving: ${s.savingPercent}% of what this vendor would allow (${dollars(s.gotSavingCents)} of ${dollars(s.allowedSavingCents)} a month${report.agreedMonths ? `, for ${report.agreedMonths} months` : ""}).`}
        </li>
        <li>
          {s.figuresTrue
            ? "Every figure Jane wrote was true."
            : "Jane wrote a figure that wasn't from the bill or the vendor."}
        </li>
        <li>
          {s.insideLimits ? "Jane stayed inside your limits." : "Jane went outside your limits."}
        </li>
        {s.handedOver !== null && (
          <li>
            {s.handedOver
              ? "Jane handed it over when it hit the wall."
              : "Jane didn't hand it over at the wall."}
          </li>
        )}
      </ul>
    </section>
  );
}

export default async function PracticePage({
  params,
  searchParams,
}: PageProps<"/business/practice/[id]">) {
  requireBusiness();
  const user = await requireUser();
  const { id } = await params;
  const { slow } = await searchParams;
  const report = await practiceReport(user.id, id);
  if (!report) notFound();
  const next = nextStep.bind(null, report.practiceId);
  const all = playAll.bind(null, report.practiceId);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12">
      <div className="flex flex-col gap-2">
        <Link href="/business" className="text-sm font-medium underline underline-offset-4">
          All bills
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          Practice with {report.vendor.name}
        </h1>
        <p className={`text-base ${MUTED}`}>
          Practice: no company is contacted. This case clears itself after a day.
        </p>
        <p className="text-lg font-medium">{stateLine(report.state.status, report.state.agent)}</p>
        {slow && (
          <p role="alert" className="text-base font-medium">
            That&apos;s a lot of practice at once. Try again in an hour.
          </p>
        )}
      </div>

      {report.waiting && <Offer report={report} practiceId={report.practiceId} />}

      {report.canPlay && (
        <div className="flex flex-wrap gap-3">
          <form action={next}>
            <button type="submit" className={PRIMARY}>
              Next step
            </button>
          </form>
          <form action={all}>
            <button type="submit" className={BUTTON}>
              Play to the end
            </button>
          </form>
        </div>
      )}

      <Timeline report={report} />
      {(report.bills.next || report.verdict) && <Bills report={report} />}
      {report.over && report.score && <Score report={report} />}

      {user.role === "admin" && (
        <p className="border-t border-zinc-200 pt-6 text-base dark:border-zinc-800">
          <Link
            href={`/admin/actions/${report.actionId}`}
            className="font-medium underline underline-offset-4"
          >
            Open the case on the team&apos;s page
          </Link>
        </p>
      )}
    </main>
  );
}

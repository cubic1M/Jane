import Link from "next/link";
import { notFound } from "next/navigation";
import { dollars } from "@/lib/bills/money";
import { requireBusiness } from "@/lib/bills/enabled";
import { longDay } from "@/lib/bills/report";
import { loadBillView, type BillView, type Evidence, type ViewItem } from "@/lib/bills/view";
import { requireUser } from "@/lib/session";
import { removeBill, tryAgain } from "../../actions";
import { HandleButton } from "../../handle-button";
import { ReadingProgress } from "../../reading-progress";
import { ReportViewed } from "../../report-viewed";

// One bill: while it is read, its progress; then what Jane found, or says plainly that it found
// nothing. Every finding shows how sure Jane is, and opens to the lines it rests on.
export const unstable_dynamicStaleTime = 0;

const BUTTON =
  "inline-flex h-10 items-center justify-center rounded-full border border-zinc-900 px-5 text-sm font-semibold hover:bg-zinc-100 dark:border-zinc-100 dark:hover:bg-zinc-800";
const MUTED = "text-zinc-600 dark:text-zinc-400";

const CHECKED_TEXT: Record<Evidence["checked"], string> = {
  row: "Found in your file",
  page: "Found on the page in your file",
  none: "Not checked against your file",
};

function EvidenceRow({ e }: { e: Evidence }) {
  return (
    <li className="flex flex-col gap-1 py-3">
      <q className="text-base">{e.quote}</q>
      <span className={`text-sm ${MUTED}`}>
        Page {e.page} · {CHECKED_TEXT[e.checked]}
        {e.kind === "line" && e.onBillDated ? ` · On the bill dated ${longDay(e.onBillDated)}` : ""}
        {e.kind === "line" ? ` · ${dollars(e.amountCents)}` : ""}
      </span>
      {e.kind === "line" && e.sourceUrl && (
        <a
          href={e.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm font-medium underline underline-offset-4"
        >
          The provider&apos;s own page on this charge
        </a>
      )}
    </li>
  );
}

function Finding({ item, billId }: { item: ViewItem; billId: string }) {
  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-zinc-200 p-5 dark:border-zinc-800">
      <h3 className="text-lg font-semibold">{item.title}</h3>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-base">
        {item.amount && <span className="font-medium">{item.amount}</span>}
        <span className="font-medium">Jane is {item.confidencePct}% sure</span>
      </p>
      <p className={`text-base ${MUTED}`}>{item.detail}</p>
      {item.evidence.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-base font-medium underline underline-offset-4">
            Show on the bill
          </summary>
          <ul className="mt-2 flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800">
            {item.evidence.map((e) => (
              <EvidenceRow key={e.id} e={e} />
            ))}
          </ul>
        </details>
      )}
      <HandleButton billId={billId} code={item.code} />
    </li>
  );
}

function Read({ view }: { view: BillView }) {
  return (
    <details>
      <summary className="cursor-pointer text-base font-medium underline underline-offset-4">
        Everything Jane read
      </summary>
      <div className="mt-4 flex flex-col gap-6">
        <table className="w-full text-left text-base">
          <caption className="sr-only">Lines on the bill</caption>
          <thead>
            <tr className={`text-sm ${MUTED}`}>
              <th scope="col" className="py-2 pr-4 font-medium">
                Line
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                Page
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Amount
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {view.lines.map((l) => (
              <tr key={l.id} className={l.isSubtotal ? MUTED : undefined}>
                <td className="py-2 pr-4">
                  {l.description}
                  {l.isSubtotal ? " (a total, not added again)" : ""}
                  {l.checked === "none" ? "" : " ✓"}
                </td>
                <td className="py-2 pr-4">{l.page}</td>
                <td className="py-2 text-right">{dollars(l.amountCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {view.services.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-base font-semibold">What the bill says you have</h3>
            <ul className="flex flex-col gap-1">
              {view.services.map((s) => (
                <li key={s.id}>
                  {s.name ?? s.kind}
                  {s.speedDownMbps ? `, ${s.speedDownMbps} Mbps down` : ""}
                  {s.speedUpMbps ? ` and ${s.speedUpMbps} up` : ""}
                  {s.lineCount ? `, ${s.lineCount} lines` : ""}
                  {s.phoneNumber ? `, ${s.phoneNumber}` : ""}
                  {s.equipment ? `, ${s.equipment}` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
        {view.notes.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-base font-semibold">What the bill says about dates</h3>
            <ul className="flex flex-col gap-1">
              {view.notes.map((n) => (
                <li key={n.id}>
                  <q>{n.quote}</q>
                  <span className={`text-sm ${MUTED}`}> Page {n.page}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

export default async function BillPage({
  params,
  searchParams,
}: PageProps<"/business/bills/[id]">) {
  requireBusiness();
  const user = await requireUser();
  const { id } = await params;
  const { busy } = await searchParams;
  const view = await loadBillView(user.id, id);
  if (!view) notFound();
  const { report } = view;
  const retry = tryAgain.bind(null, view.id);
  const remove = removeBill.bind(null, view.id);
  const fileHref = `/api/business/bills/${view.id}/file`;

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12">
      <div className="flex flex-col gap-2">
        <Link href="/business" className="text-sm font-medium underline underline-offset-4">
          All bills
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          {view.titleIsFromBill ? <q>{view.title}</q> : view.title}
        </h1>
        <p className={`text-base ${MUTED}`}>
          {view.billDate ? `Bill dated ${longDay(view.billDate)}` : view.fileName}
          {view.accountLast4 ? ` · Account ending ${view.accountLast4}` : ""}
          {view.totalDueCents !== null ? ` · ${dollars(view.totalDueCents)} due` : ""}
        </p>
      </div>

      {busy === "1" && (
        <p role="status" className="text-base font-medium">
          That&apos;s a lot of bills at once. Try again in an hour.
        </p>
      )}

      {report.state === "reading" && <ReadingProgress billId={view.id} />}

      {report.state !== "reading" && (
        <section aria-label="What Jane found" className="flex flex-col gap-5">
          <h2 className="text-2xl font-semibold">{report.headline}</h2>
          {view.items.length > 0 && (
            <ul className="flex flex-col gap-4">
              {view.items.map((item) => (
                <Finding key={item.id} item={item} billId={view.id} />
              ))}
            </ul>
          )}
          {report.state === "nothing" && (
            <details>
              <summary className="cursor-pointer text-base font-medium underline underline-offset-4">
                What Jane checked
              </summary>
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-6 text-base">
                {report.checked.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </details>
          )}
          {report.notChecked.length > 0 && (
            <details open={report.state !== "findings" && report.state !== "nothing"}>
              <summary className="cursor-pointer text-base font-medium underline underline-offset-4">
                {report.state === "needs_review" || report.state === "failed"
                  ? "Why"
                  : "What Jane could not check"}
              </summary>
              <ul className="mt-2 flex list-disc flex-col gap-1 pl-6 text-base">
                {report.notChecked.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </details>
          )}
          {view.lines.length > 0 && <Read view={view} />}
          <ReportViewed billId={view.id} />
        </section>
      )}

      <div className="flex flex-wrap gap-3 border-t border-zinc-200 pt-6 dark:border-zinc-800">
        <a href={fileHref} className={BUTTON}>
          Download the original
        </a>
        {(report.state === "findings" || report.state === "nothing") && (
          <Link href={`/business/practice/new?bill=${view.id}`} className={BUTTON}>
            Practice a negotiation
          </Link>
        )}
        {view.status === "read" && view.accountLast4 && (
          <Link href={`/business/letters/new?bill=${view.id}`} className={BUTTON}>
            Sign a permission letter
          </Link>
        )}
        {report.state === "failed" && view.canRetry && (
          <form action={retry}>
            <button type="submit" className={BUTTON}>
              Try reading it again
            </button>
          </form>
        )}
        <form action={remove}>
          <button type="submit" className={BUTTON}>
            Delete this bill
          </button>
        </form>
      </div>
    </main>
  );
}

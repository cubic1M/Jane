import Link from "next/link";
import { requireBusiness } from "@/lib/bills/enabled";
import { listBills } from "@/lib/bills/view";
import { longDay } from "@/lib/bills/report";
import { listPractice } from "@/lib/practice/engine/report";
import { requireUser } from "@/lib/session";
import { UploadForm } from "./upload-form";

// The bill check: give Jane one phone or internet bill, and see what it found. Reachable by its
// address only (no link from the consumer pages), and a 404 while BUSINESS is off.
export const unstable_dynamicStaleTime = 0;

export default async function BusinessPage() {
  requireBusiness();
  const user = await requireUser();
  const bills = await listBills(user.id);
  const practice = await listPractice(user.id);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-10 px-4 py-10 sm:px-6 sm:py-12">
      <section className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Check a phone or internet bill</h1>
        <p className="text-lg text-zinc-700 dark:text-zinc-300">
          Give Jane one bill. It reads every line and shows anything worth a look. It does not
          contact your provider.
        </p>
      </section>

      <section
        aria-label="Add a bill"
        className="rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800"
      >
        <UploadForm />
      </section>

      {practice.length > 0 && (
        <section aria-label="Practice cases" className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold">Practice cases</h2>
          <ul className="flex flex-col divide-y divide-zinc-200 rounded-2xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {practice.map((p) => (
              <li key={p.practiceId}>
                <Link
                  href={`/business/practice/${p.practiceId}`}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4 hover:bg-zinc-50 dark:hover:bg-zinc-900"
                >
                  <span className="text-base font-medium">Practice with {p.vendor}</span>
                  <span className="text-sm font-medium">{p.state}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {bills.length > 0 && (
        <section aria-label="Your bills" className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold">Your bills</h2>
          <ul className="flex flex-col divide-y divide-zinc-200 rounded-2xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {bills.map((bill) => (
              <li key={bill.id}>
                <Link
                  href={`/business/bills/${bill.id}`}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4 hover:bg-zinc-50 dark:hover:bg-zinc-900"
                >
                  <span className="flex flex-col">
                    <span className="text-base font-medium">{bill.title}</span>
                    <span className="text-sm text-zinc-600 dark:text-zinc-400">
                      {bill.billDate ? `Bill dated ${longDay(bill.billDate)}` : "Date not read yet"}
                    </span>
                  </span>
                  <span className="text-sm font-medium">
                    {bill.status === "read"
                      ? bill.findingCount === 0
                        ? "Nothing to flag"
                        : `${bill.findingCount} to look at`
                      : bill.statusLabel}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

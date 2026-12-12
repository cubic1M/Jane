import Link from "next/link";
import { notFound } from "next/navigation";
import { NOT_CONTACTING_NOTE } from "@/config/letter";
import { requireBusiness } from "@/lib/bills/enabled";
import { startOf } from "@/lib/letters/sign";
import { requireUser } from "@/lib/session";
import { LetterForm } from "./letter-form";

// Start a permission letter from a bill Jane has read: prefilled from the bill and the business, then the
// whole letter is shown before anything is signed. A 404 while BUSINESS is off, for a bill that is not the
// person's own, and for a sample or practice person.
export const unstable_dynamicStaleTime = 0;

export default async function NewLetterPage({ searchParams }: PageProps<"/business/letters/new">) {
  requireBusiness();
  const user = await requireUser();
  const { bill: billId } = await searchParams;
  if (typeof billId !== "string") notFound();
  const start = await startOf(user.id, billId);
  if (!start) notFound();

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12">
      <div className="flex flex-col gap-2">
        <Link
          href={`/business/bills/${start.billId}`}
          className="text-sm font-medium underline underline-offset-4"
        >
          Back to the bill
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">A permission letter</h1>
        <p className="text-lg text-zinc-700 dark:text-zinc-300">
          Let Jane speak to {start.vendorName || "your provider"} about this one account.{" "}
          {NOT_CONTACTING_NOTE}
        </p>
      </div>
      <section
        aria-label="The letter's details"
        className="rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800"
      >
        {start.usable ? (
          <LetterForm start={start} />
        ) : (
          <p className="text-base">
            Jane could not read an account number and a company from this bill, so a letter cannot
            be written for it.
          </p>
        )}
      </section>
    </main>
  );
}

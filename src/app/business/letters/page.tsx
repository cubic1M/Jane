import Link from "next/link";
import { notFound } from "next/navigation";
import { NOT_CONTACTING_NOTE } from "@/config/letter";
import { requireBusiness } from "@/lib/bills/enabled";
import { longDay } from "@/lib/bills/report";
import { listLetters, type LetterRow } from "@/lib/letters/view";
import { requireUser } from "@/lib/session";
import { isTrialUser } from "@/lib/trial-ids";

// The permission letters a business has signed: the ones that count, then the ones that ended or ran
// out, each with its day. A 404 while BUSINESS is off, and for a sample or practice person.
export const unstable_dynamicStaleTime = 0;

const WORDS: Record<LetterRow["life"], (row: LetterRow) => string> = {
  valid: (row) => `In force until the end of ${longDay(row.lastDay)}`,
  ended: (row) => `Ended ${row.endedOn ? longDay(row.endedOn) : ""}`.trim(),
  expired: (row) => `Ran out after ${longDay(row.lastDay)}`,
};

export default async function LettersPage() {
  requireBusiness();
  const user = await requireUser();
  if (isTrialUser(user.id)) notFound();
  const letters = await listLetters(user.id);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12">
      <div className="flex flex-col gap-2">
        <Link href="/business" className="text-sm font-medium underline underline-offset-4">
          Back to your bills
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">Permission letters</h1>
        <p className="text-lg text-zinc-700 dark:text-zinc-300">
          A letter is what you sign so Jane may speak to your phone or internet provider about one
          account. {NOT_CONTACTING_NOTE} Start one from a bill Jane has read.
        </p>
      </div>
      {letters.length === 0 ? (
        <p className="text-base">You have not signed a letter yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-zinc-200 rounded-2xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {letters.map((letter) => (
            <li key={letter.id}>
              <Link
                href={`/business/letters/${letter.id}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4 hover:bg-zinc-50 dark:hover:bg-zinc-900"
              >
                <span className="flex flex-col">
                  <span className="text-base font-medium">
                    {letter.vendorName}, account ending {letter.last4}
                  </span>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">
                    {letter.businessName} · signed {longDay(letter.signedOn)}
                  </span>
                </span>
                <span className="text-sm font-medium">{WORDS[letter.life](letter)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

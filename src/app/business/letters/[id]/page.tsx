import Link from "next/link";
import { notFound } from "next/navigation";
import { KEPT_NOTE, NOT_CONTACTING_NOTE, VENDOR_CODE_NOTE } from "@/config/letter";
import { requireBusiness } from "@/lib/bills/enabled";
import { longDay } from "@/lib/bills/report";
import { loadLetter } from "@/lib/letters/view";
import { requireUser } from "@/lib/session";
import { LetterActions } from "../letter-buttons";
import { LetterViewed } from "../letter-viewed";

// One signed letter: its words exactly as signed, printable with the browser's print, and the button
// that ends it. A 404 while BUSINESS is off, for a letter that is not the person's own, and for a sample
// or practice person.
export const unstable_dynamicStaleTime = 0;

export default async function LetterPage({
  params,
  searchParams,
}: PageProps<"/business/letters/[id]">) {
  requireBusiness();
  const user = await requireUser();
  const { id } = await params;
  const letter = await loadLetter(user.id, id);
  if (!letter) notFound();
  const { slow } = await searchParams;
  const counts = letter.life === "valid";

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12 print:max-w-none print:p-0">
      <div className="flex flex-col gap-2 print:hidden">
        <Link href="/business/letters" className="text-sm font-medium underline underline-offset-4">
          All permission letters
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">
          {letter.vendorName}, account ending {letter.last4}
        </h1>
        <p className="text-lg font-medium">
          {counts && `In force until the end of ${longDay(letter.lastDay)}.`}
          {letter.life === "ended" && letter.endedOn && `Ended ${longDay(letter.endedOn)}.`}
          {letter.life === "expired" && `Ran out after ${longDay(letter.lastDay)}.`}
        </p>
        <p className="text-base text-zinc-700 dark:text-zinc-300">{NOT_CONTACTING_NOTE}</p>
        {slow && (
          <p role="status" className="text-base font-medium">
            That is a lot of tries at once. Try again in an hour.
          </p>
        )}
      </div>

      <article
        aria-label="The signed letter"
        className="whitespace-pre-wrap break-words rounded-2xl border border-zinc-300 p-6 text-base leading-relaxed dark:border-zinc-700 print:rounded-none print:border-0 print:p-0 print:text-black"
      >
        {letter.text}
      </article>

      <LetterActions letterId={letter.id} counts={counts} />

      <div className="flex flex-col gap-2 text-sm text-zinc-700 dark:text-zinc-300 print:hidden">
        <p>{KEPT_NOTE}</p>
        <p>{VENDOR_CODE_NOTE}</p>
        <p>
          Signed by {letter.signerName} on {longDay(letter.signedOn)} · words version{" "}
          {letter.templateVersion} · fingerprint {letter.textSha256.slice(0, 16)}
        </p>
      </div>
      <LetterViewed letterId={letter.id} />
    </main>
  );
}

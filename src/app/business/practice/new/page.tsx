import Link from "next/link";
import { notFound } from "next/navigation";
import { requireBusiness } from "@/lib/bills/enabled";
import { scopedFor } from "@/lib/db-scoped";
import { dollars, monthlyPriceOf, type SnapLine } from "@/lib/practice/bill-math";
import { DESK_IDS, DESKS } from "@/lib/practice/world/desks";
import { requireUser } from "@/lib/session";
import { StartForm } from "../start-form";

// Practice a negotiation on a bill Jane has read: set the two prices, pick a practice vendor, and watch
// Jane work it. Nothing here contacts a company. A 404 while BUSINESS is off, and for a bill that is
// not the person's own.
export const unstable_dynamicStaleTime = 0;

export default async function NewPracticePage({
  searchParams,
}: PageProps<"/business/practice/new">) {
  requireBusiness();
  const user = await requireUser();
  const { bill: billId } = await searchParams;
  if (typeof billId !== "string") notFound();
  const bill = await scopedFor(user.id).businessBills.findFirst({
    where: { id: billId, status: "read" },
    select: { id: true, lines: { orderBy: { position: "asc" } } },
  });
  if (!bill) notFound();
  const current = monthlyPriceOf(
    bill.lines.map((l) => ({ ...l, chargeClass: l.chargeClass })) as unknown as SnapLine[],
  );
  const desks = DESK_IDS.map((id) => ({ id, name: DESKS[id].name, blurb: DESKS[id].blurb }));

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6 sm:py-12">
      <div className="flex flex-col gap-2">
        <Link
          href={`/business/bills/${bill.id}`}
          className="text-sm font-medium underline underline-offset-4"
        >
          Back to the bill
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">Practice a negotiation</h1>
        <p className="text-lg text-zinc-700 dark:text-zinc-300">
          Jane tries to lower this bill with a practice vendor. You set the limits; Jane never tells
          the vendor what they are. It asks you before it agrees to anything it shouldn&apos;t.
        </p>
      </div>
      <section
        aria-label="Set up the practice"
        className="rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800"
      >
        {current > 0 ? (
          <StartForm billId={bill.id} desks={desks} currentDollars={dollars(current)} />
        ) : (
          <p className="text-base">This bill has no monthly price to practice on.</p>
        )}
      </section>
    </main>
  );
}

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AppHeader, PageLoading } from "@/components/app-header";
import { FillSheet } from "@/components/fill-sheet";
import { entryById } from "@/config/prefill";
import { log } from "@/lib/log";
import { sheetForPage } from "@/lib/prefill/view";
import { requireUser } from "@/lib/session";

// A fill sheet on a page of its own: /fill/<entry>/<finding id or tax year>. The ref is resolved on
// the server to the signed-in person's own finding or tax year; another person's, a made-up one and
// an entry that is off for this person are the same "not found". A finding's sheet opens only after
// the person's own Yes, so a finding with none goes back to its card.

const REF = /^[A-Za-z0-9_-]{1,64}$/;

async function Sheet({ params }: Pick<PageProps<"/fill/[entry]/[ref]">, "params">) {
  const user = await requireUser();
  const { entry: entryId, ref } = await params;
  const entry = entryById(entryId);
  if (!entry || !REF.test(ref)) notFound();
  const result = await sheetForPage(user.id, entry.id, ref, {}, (error) =>
    log.error("Opening a fill sheet failed", {
      name: error instanceof Error ? error.name : "unknown",
    }),
  );
  if (result.state === "off") notFound();
  if (result.state === "none") {
    // The sheet exists but needs the person's own Yes first: back to the card that asks for it.
    if (entry.about !== "tax_year") redirect(`/report/${ref}`);
    notFound();
  }
  const back =
    entry.about === "tax_year"
      ? { href: "/taxes", label: "Back to taxes" }
      : {
          href: `/report/${ref}`,
          label: "Back to the card",
        };
  return (
    <>
      <AppHeader user={user} />
      <Link
        href={back.href}
        className="inline-flex min-h-11 items-center self-start text-sm text-zinc-500 hover:underline"
      >
        ‹ {back.label}
      </Link>
      <FillSheet result={result} />
    </>
  );
}

export default function FillPage({ params }: PageProps<"/fill/[entry]/[ref]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 py-10 sm:px-6 sm:py-12">
      <Suspense fallback={<PageLoading />}>
        <Sheet params={params} />
      </Suspense>
    </main>
  );
}

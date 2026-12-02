import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AppHeader } from "@/components/app-header";
import { FillSheet } from "@/components/fill-sheet";
import { entryById } from "@/config/prefill";
import type { PrismaClient } from "@/generated/prisma/client";
import { log } from "@/lib/log";
import { sheetForPage } from "@/lib/prefill/view";
import { requireUser } from "@/lib/session";

// The body of /fill/<entry>/<finding id or tax year> (page.tsx draws the frame). The ref is resolved
// on the server to the signed-in person's own finding or tax year; another person's, a made-up one
// and an entry that is off for this person (PREFILL_SHEET) are the same "not found". A finding's sheet
// opens only after the person's own Yes, so a finding with none goes back to its card. Here, and not
// in page.tsx, so a test can call it (a page file may export nothing but the page).

const REF = /^[A-Za-z0-9_-]{1,64}$/;

export async function FillBody({
  params,
  client,
}: {
  params: Promise<{ entry: string; ref: string }>;
  // For tests: the database the sheet reads.
  client?: PrismaClient;
}) {
  const user = await requireUser();
  const { entry: entryId, ref } = await params;
  const entry = entryById(entryId);
  if (!entry || !REF.test(ref)) notFound();
  const result = await sheetForPage(user.id, entry.id, ref, { client }, (error) =>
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

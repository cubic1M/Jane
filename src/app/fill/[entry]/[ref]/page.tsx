import { Suspense } from "react";
import { PageLoading } from "@/components/app-header";
import { FillBody } from "./fill-body";

// A fill sheet on a page of its own: /fill/<entry>/<finding id or tax year>. What it shows, and when
// it is not found, is in fill-body.tsx.
export default function FillPage({ params }: PageProps<"/fill/[entry]/[ref]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-4 py-10 sm:px-6 sm:py-12">
      <Suspense fallback={<PageLoading />}>
        <FillBody params={params} />
      </Suspense>
    </main>
  );
}

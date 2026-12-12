import Link from "next/link";
import type { ReactNode } from "react";
import { requireBusiness } from "@/lib/bills/enabled";

// The bill check's frame: its own small header (the consumer pages' navigation is not here). Not there
// at all while BUSINESS is off.
export default function BusinessLayout({ children }: { children: ReactNode }) {
  requireBusiness();
  return (
    <div className="flex min-h-screen flex-1 flex-col">
      <header className="border-b border-zinc-200 dark:border-zinc-800 print:hidden">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <Link href="/business" className="text-base font-semibold">
            Jane for business
          </Link>
          <span className="text-sm text-zinc-600 dark:text-zinc-400">Phone and internet bills</span>
        </div>
      </header>
      {children}
    </div>
  );
}

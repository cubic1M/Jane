"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const STEPS = ["Saved", "Reading", "Checking"] as const;
const POLL_MS = 3000;
// After this long without an answer the page says it is slow, and stays.
const SLOW_MS = 5 * 60 * 1000;

// Shown while a bill is being read: asks the status route every few seconds and shows the report the
// moment there is one. Nothing is sent but the bill's own id.
export function ReadingProgress({ billId }: { billId: string }) {
  const router = useRouter();
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    const timer = setInterval(async () => {
      setSeconds(Math.round((Date.now() - started) / 1000));
      try {
        const response = await fetch(`/api/business/bills/${billId}/status`, { cache: "no-store" });
        if (!response.ok || stopped) return;
        const { status } = (await response.json()) as { status: string };
        if (status !== "uploaded" && status !== "reading") {
          stopped = true;
          router.refresh();
        }
      } catch {
        // A dropped connection: the next tick asks again.
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [billId, router]);

  const current = seconds < 6 ? 1 : seconds < 40 ? 1 : 2;
  return (
    <section
      aria-label="Reading your bill"
      className="flex flex-col gap-4 rounded-2xl border border-zinc-200 p-6 dark:border-zinc-800"
    >
      <h2 className="text-lg font-semibold">Jane is reading this bill.</h2>
      <ol className="flex flex-wrap gap-x-6 gap-y-2 text-base">
        {STEPS.map((step, i) => (
          <li
            key={step}
            aria-current={i === current ? "step" : undefined}
            className={
              i < current
                ? "font-medium"
                : i === current
                  ? "font-semibold underline underline-offset-4"
                  : "text-zinc-500"
            }
          >
            {i < current ? "✓ " : ""}
            {step}
          </li>
        ))}
      </ol>
      <p className="text-base text-zinc-600 dark:text-zinc-400">
        {seconds * 1000 > SLOW_MS
          ? "This is taking longer than usual. You can leave this page: Jane keeps going."
          : "This takes about a minute. You can leave this page: Jane keeps going."}
      </p>
    </section>
  );
}

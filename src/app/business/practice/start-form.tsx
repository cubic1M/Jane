"use client";

import { useActionState } from "react";
import { startPracticeCase, type PracticeFormState } from "./actions";

const FIELD =
  "block w-full rounded-xl border border-zinc-300 bg-white p-3 text-base dark:border-zinc-700 dark:bg-zinc-900";

type Desk = { id: string; name: string; blurb: string };

// Two prices and a vendor, then the case. The prices are the owner's, set once: Jane never tells the
// vendor either.
export function StartForm({
  billId,
  desks,
  currentDollars,
}: {
  billId: string;
  desks: Desk[];
  currentDollars: string;
}) {
  const [state, action, pending] = useActionState<PracticeFormState, FormData>(
    startPracticeCase,
    null,
  );
  return (
    <form action={action} className="flex flex-col gap-6">
      <input type="hidden" name="bill" value={billId} />
      <label className="flex flex-col gap-2 text-base font-medium">
        The price you&apos;d like, a month
        <input name="target" inputMode="decimal" required placeholder="75.00" className={FIELD} />
        <span className="text-sm font-normal text-zinc-600 dark:text-zinc-400">
          The bill says {currentDollars} a month now.
        </span>
      </label>
      <label className="flex flex-col gap-2 text-base font-medium">
        The most Jane may agree to without asking you, a month
        <input name="accept" inputMode="decimal" required placeholder="90.00" className={FIELD} />
        <span className="text-sm font-normal text-zinc-600 dark:text-zinc-400">
          Anything above this, or that needs a new contract, comes to you for a yes or no.
        </span>
      </label>
      <fieldset className="flex flex-col gap-3">
        <legend className="text-base font-medium">Who to practice with</legend>
        {desks.map((desk, i) => (
          <label
            key={desk.id}
            className="flex items-start gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800"
          >
            <input
              type="radio"
              name="desk"
              value={desk.id}
              defaultChecked={i === 0}
              className="mt-1"
            />
            <span className="flex flex-col">
              <span className="text-base font-medium">{desk.name}</span>
              <span className="text-sm text-zinc-600 dark:text-zinc-400">{desk.blurb}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-base">
        This is practice. No company is contacted: a practice vendor answers, and the case clears
        itself after a day.
      </p>
      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-12 items-center justify-center self-start rounded-full bg-zinc-900 px-7 text-base font-semibold text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
      >
        {pending ? "Starting…" : "Start the practice"}
      </button>
      {state && !state.ok && (
        <p role="alert" className="text-base font-medium">
          {state.message}
        </p>
      )}
    </form>
  );
}

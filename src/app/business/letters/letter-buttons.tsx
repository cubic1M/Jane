"use client";

import { useState } from "react";
import { endLetterNow } from "./actions";

const BUTTON =
  "inline-flex h-10 items-center justify-center rounded-full border border-zinc-900 px-5 text-sm font-semibold hover:bg-zinc-100 dark:border-zinc-100 dark:hover:bg-zinc-800";

// Print is the browser's own; ending asks once, then ends at once.
export function LetterActions({ letterId, counts }: { letterId: string; counts: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3 print:hidden">
      <button type="button" className={BUTTON} onClick={() => window.print()}>
        Print this letter
      </button>
      {counts &&
        (asking ? (
          <form
            action={endLetterNow.bind(null, letterId)}
            className="flex flex-wrap items-center gap-3"
          >
            <span className="text-base font-medium">End this permission now?</span>
            <button type="submit" className={BUTTON}>
              Yes, end it
            </button>
            <button type="button" className={BUTTON} onClick={() => setAsking(false)}>
              Keep it
            </button>
          </form>
        ) : (
          <button type="button" className={BUTTON} onClick={() => setAsking(true)}>
            End this permission
          </button>
        ))}
    </div>
  );
}

"use client";

import { useActionState } from "react";
import { saveOwnAiAnswers, type OwnAiState } from "./actions";

const INPUT =
  "rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700";
const LABEL = "flex flex-col gap-1 text-xs font-medium";

// Gate 1's #6: a founder's two numbers and the date they asked, nothing else. A refused entry
// stays in the fields to correct; a saved one clears them.
export function OwnAiForm() {
  const [state, action, pending] = useActionState<OwnAiState, FormData>(saveOwnAiAnswers, null);
  return (
    <form action={action} data-own-ai-form="" className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label htmlFor="own-ai-asked" className={LABEL}>
          People asked
          <input
            id="own-ai-asked"
            name="asked"
            defaultValue={state?.fields?.asked}
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            required
            className={INPUT}
          />
        </label>
        <label htmlFor="own-ai-said-yes" className={LABEL}>
          Said yes
          <input
            id="own-ai-said-yes"
            name="saidYes"
            defaultValue={state?.fields?.saidYes}
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            required
            className={INPUT}
          />
        </label>
        <label htmlFor="own-ai-asked-on" className={LABEL}>
          Date asked
          <input
            id="own-ai-asked-on"
            name="askedOn"
            defaultValue={state?.fields?.askedOn}
            type="date"
            required
            className={INPUT}
          />
        </label>
      </div>
      {state && (
        <p role={state.ok ? "status" : "alert"} className="text-sm font-medium">
          {state.message}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-10 items-center self-start rounded-full border border-zinc-300 px-4 text-sm font-semibold hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
      >
        {pending ? "Saving…" : "Save entry"}
      </button>
    </form>
  );
}

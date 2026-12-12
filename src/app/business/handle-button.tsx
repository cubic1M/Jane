"use client";

import { useActionState } from "react";
import { handleBill, type FormState } from "./actions";

// "Let Jane handle it": says the person wants it, and nothing else happens.
export function HandleButton({ billId, code }: { billId: string; code: string | null }) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    () => handleBill(billId, code),
    null,
  );
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <button
        type="submit"
        disabled={pending || state?.ok === true}
        className="inline-flex h-10 items-center justify-center rounded-full border border-zinc-900 px-5 text-sm font-semibold hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-100 dark:hover:bg-zinc-800"
      >
        Let Jane handle it
      </button>
      {state && (
        <span role={state.ok ? "status" : "alert"} className="text-sm">
          {state.message}
        </span>
      )}
    </form>
  );
}

"use client";

import { useActionState, useState } from "react";
import { SubmitButton } from "@/components/submit-button";
import { forgetAllMemory, type DeleteAllState } from "./actions";
import { forgetRecordFactAction, saveContactFact, type RecordActionState } from "./record-actions";

// The forms on What Jane knows for the names and emails Jane keeps, and for
// "Delete all memory". Each says in a plain sentence when it did not work, and nothing says it worked
// until it did.

const LINK = "font-medium underline underline-offset-2 hover:no-underline";
const MUTED = "text-sm text-zinc-600 dark:text-zinc-400";
const FAILED = "border-l-4 border-zinc-900 pl-2 text-sm font-semibold dark:border-zinc-100";

// Forget one fact, by the id of its row. A failure shows under the button; a success refreshes the
// page, and the fact is gone.
export function ForgetRecordFact({ factId, label }: { factId: string; label: string }) {
  const [state, action] = useActionState<RecordActionState, FormData>(forgetRecordFactAction, null);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="factId" value={factId} />
      <SubmitButton
        className={`relative inline-flex min-h-11 min-w-11 items-center text-sm ${LINK}`}
      >
        Forget<span className="sr-only">: {label}</span>
      </SubmitButton>
      {state && !state.ok && (
        <p role="alert" className={FAILED}>
          {state.message}
        </p>
      )}
    </form>
  );
}

// The person's own name, or the email they want letters written from: typed, never guessed.
export function ContactFact({
  fact,
  label,
  current,
  type,
}: {
  fact: "name" | "email";
  label: string;
  current: string;
  type: "text" | "email";
}) {
  const [state, action] = useActionState<RecordActionState, FormData>(saveContactFact, null);
  const field = `record-${fact}`;
  // What is in the box is state, not the form's own: React empties an uncontrolled field when an
  // action finishes, and a refused value has to stay where the person can see what to fix. When what
  // is saved changes (saved here, forgotten, or changed in another tab) the box follows it.
  const [typed, setTyped] = useState(current);
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setTyped(current);
  }
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="fact" value={fact} />
      <label htmlFor={field} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={field}
          name="value"
          type={type}
          required
          maxLength={254}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          autoComplete={fact === "name" ? "name" : "email"}
          placeholder={fact === "name" ? "Priya Raman" : "priya@example.com"}
          className="h-11 min-w-0 flex-1 basis-56 rounded-lg border border-zinc-300 bg-white px-3 dark:border-zinc-700 dark:bg-zinc-900"
        />
        <SubmitButton className="relative h-11 min-w-11 rounded-full border border-zinc-900 px-5 text-sm font-semibold dark:border-zinc-100">
          Save<span className="sr-only">: {label}</span>
        </SubmitButton>
      </div>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? MUTED : FAILED}>
          {state.message}
        </p>
      )}
    </form>
  );
}

// Delete all memory: only with the box ticked. When it fails part-way the page says what is still
// there.
export function DeleteAllMemory() {
  const [state, action] = useActionState<DeleteAllState, FormData>(forgetAllMemory, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="confirm" value="yes" required className="h-4 w-4" />I
          understand this can&apos;t be undone
        </label>
        <SubmitButton className="relative h-11 rounded-full bg-zinc-900 px-4 text-sm font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900">
          Delete all memory
        </SubmitButton>
      </div>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? MUTED : FAILED}>
          {state.message}
        </p>
      )}
    </form>
  );
}

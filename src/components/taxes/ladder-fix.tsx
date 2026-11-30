"use client";

import { createContext, useActionState, useContext, useState, type ReactNode } from "react";
import {
  answerFilingAction,
  ladderFixAction,
  ladderUndoAction,
  type LadderFixState,
} from "@/app/taxes/ladder-actions";
import type { LadderFix } from "@/lib/tax-ladder";
import { resultWords } from "@/lib/tax-ladder-words";

// The taps on the calculation ladder (/taxes): say a line is wrong and fix it there, with what it
// changed shown at once. Client-side only here, so Home's JavaScript budget does not carry them.

const BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-full border border-zinc-400 px-4 text-sm font-medium hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-600 dark:hover:bg-zinc-900";
const FIELD =
  "min-h-11 w-full rounded border border-zinc-400 bg-transparent px-2 text-sm dark:border-zinc-600";

// The last change, kept above the ladder: the row a person tapped may be gone once the estimate has
// moved (a payer left out is no longer listed), but what it did stays in view until the next change.
const Feedback = createContext<(state: LadderFixState) => void>(() => {});

export function LadderFeedback({ children }: { children: ReactNode }) {
  const [last, setLast] = useState<LadderFixState>(null);
  return (
    <Feedback.Provider value={setLast}>
      <div aria-live="polite" className="text-sm font-medium">
        {last?.ok && !last.after && <p>{last.message}</p>}
        {last?.ok && last.before && last.after && (
          <p
            data-testid="before-after"
            className="rounded border border-zinc-400 p-2 dark:border-zinc-600"
          >
            Before: {resultWords(last.before)}. Now: {resultWords(last.after)}.
          </p>
        )}
        {last?.ok === false && <p>{last.message}</p>}
      </div>
      {children}
    </Feedback.Provider>
  );
}

// The result is reported from inside the action, not from an effect: the row that was tapped can be
// gone (a payer left out) in the same render that brings the new figures.
function useLadderAction(action: typeof ladderFixAction | typeof answerFilingAction) {
  const report = useContext(Feedback);
  return useActionState(async (previous: LadderFixState, formData: FormData) => {
    const result = await action(previous, formData);
    report(result);
    return result;
  }, null);
}

// "That isn't income": a refund, another year's pay or money that is not theirs all leave the year's
// income the same way.
export function LeaveOutButton({ payerKey, label }: { payerKey: string; label: string }) {
  const [, action, pending] = useLadderAction(ladderFixAction);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="kind" value="not_income" />
      <input type="hidden" name="payerKey" value={payerKey} />
      <button type="submit" disabled={pending} className={BUTTON}>
        Not income<span className="sr-only">: {label}</span>
      </button>
    </form>
  );
}

const CHOICES: Record<LadderFix, { prompt: string; kinds: [string, string][] }> = {
  income_amount: {
    prompt: "The amount is different",
    kinds: [
      ["wages", "My pay so far this year is"],
      ["self_employed", "My self-employment income so far is"],
    ],
  },
  deduction: {
    prompt: "Something comes off that Jane missed",
    kinds: [
      ["deduction", "A deduction of"],
      ["business_cost", "A cost of my work of"],
    ],
  },
  withheld: {
    prompt: "The amount withheld is different",
    kinds: [["withheld", "Tax withheld so far is"]],
  },
  paid: {
    prompt: "This is a tax payment",
    kinds: [
      ["paid_federal", "I paid the IRS"],
      ["paid_state", "I paid my state"],
    ],
  },
};

export function FixForm({ fix, kind, label }: { fix: LadderFix; kind?: string; label?: string }) {
  const [, action, pending] = useLadderAction(ladderFixAction);
  const choice = CHOICES[fix];
  const kinds = kind ? choice.kinds.filter(([k]) => k === kind) : choice.kinds;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium underline underline-offset-2">
        {label ?? (
          <>
            This is wrong<span className="sr-only">: {choice.prompt}</span>
          </>
        )}
      </summary>
      <form action={action} className="mt-2 flex flex-col gap-2">
        <fieldset className="flex flex-col gap-1">
          <legend className="font-medium">{choice.prompt}</legend>
          {kinds.map(([k, text], i) => (
            <label key={k} className="flex min-h-11 items-center gap-2">
              <input type="radio" name="kind" value={k} defaultChecked={i === 0} />
              {text}
            </label>
          ))}
        </fieldset>
        <label className="flex flex-col gap-1">
          Amount in dollars
          <input name="amount" inputMode="decimal" required className={FIELD} placeholder="$0.00" />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={pending} className={BUTTON}>
            Work it out again
          </button>
        </div>
      </form>
    </details>
  );
}

export function UndoOne({ id, label }: { id: string; label: string }) {
  const [, action, pending] = useLadderAction(ladderUndoAction);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className={BUTTON}>
        Undo<span className="sr-only">: {label}</span>
      </button>
    </form>
  );
}

const FILING: [string, string][] = [
  ["single", "Single"],
  ["married_joint", "Married filing jointly"],
  ["married_separate", "Married filing separately"],
  ["head_of_household", "Head of household"],
];

// One tap per choice, under the assumption that says how Jane assumed the person files.
export function FilingChoices() {
  const [, action, pending] = useLadderAction(answerFilingAction);
  return (
    <form action={action} className="flex flex-col gap-2">
      <p className="text-sm font-medium">How do you file?</p>
      <div className="flex flex-wrap gap-2">
        {FILING.map(([value, text]) => (
          <button
            key={value}
            type="submit"
            name="status"
            value={value}
            disabled={pending}
            className={BUTTON}
          >
            {text}
          </button>
        ))}
      </div>
    </form>
  );
}

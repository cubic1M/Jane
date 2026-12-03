"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CopyButton } from "@/components/copy-button";
import { DemoAdviceLabel } from "@/components/demo-advice-label";
import { dayLabel } from "@/lib/day-label";
import type { FillAction } from "@/lib/prefill/event";
import type { Missing, RenderedPart } from "@/lib/prefill/types";
import type { SheetView } from "@/lib/prefill/view";
import { chipOf } from "@/lib/prefill/words";

// The fill sheet's interactive half (design note E). The server component (fill-sheet.tsx) opens the
// sheet; this draws it from the view it is given and keeps it fresh as the person answers. There is
// NO Send button anywhere: the person copies, opens their own mail app, or saves, and presses send
// themself. Nothing typed here is kept except through POST /api/fill/answer.

const PILL =
  "inline-flex min-h-11 items-center justify-center rounded-full border border-zinc-300 px-4 text-sm font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900";
const PRIMARY =
  "inline-flex h-12 items-center justify-center self-start rounded-full bg-zinc-700 px-6 font-semibold text-white hover:bg-zinc-800 disabled:opacity-50";
const INPUT =
  "min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-base dark:border-zinc-700 dark:bg-zinc-950";
const LINK = "inline-flex min-h-11 items-center font-medium text-zinc-700 hover:underline";

// What prints when the person saves as PDF: the sheet alone, none of the page around it.
const PRINT_CSS = `@media print {
  body * { visibility: hidden; }
  [data-fill-sheet], [data-fill-sheet] * { visibility: visible; }
  [data-fill-sheet] { position: absolute; left: 0; top: 0; width: 100%; }
  [data-fill-sheet] [data-no-print] { display: none !important; }
}`;

type Applied = { blank: string; value: string };

// One question: taps for a choice, one labelled box for a name or an email.
function Ask({
  missing,
  question,
  busy,
  error,
  onAnswer,
  onCancel,
}: {
  missing: Pick<Missing, "type" | "choices">;
  question: string;
  busy: boolean;
  error: string | null;
  onAnswer: (value: string) => void;
  onCancel?: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  return (
    <div className="flex flex-col gap-2">
      {missing.type === "choice" ? (
        <>
          <p className="font-medium">{question}</p>
          <div className="flex flex-wrap gap-2">
            {missing.choices?.map((choice) => (
              <button
                key={choice.value}
                type="button"
                disabled={busy}
                onClick={() => onAnswer(choice.value)}
                className={PILL}
              >
                {choice.label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <form
          method="post"
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim() !== "") onAnswer(value);
          }}
        >
          <label htmlFor={id} className="font-medium">
            {question}
          </label>
          <div className="flex gap-2">
            <input
              id={id}
              name="answer"
              type={missing.type === "email" ? "email" : "text"}
              autoComplete={missing.type === "email" ? "email" : "name"}
              maxLength={254}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-describedby={error ? `${id}-error` : undefined}
              aria-invalid={error ? true : undefined}
              className={`${INPUT} min-w-0 flex-1`}
            />
            <button type="submit" disabled={busy || value.trim() === ""} className={PILL}>
              Save
            </button>
            {onCancel && (
              <button type="button" onClick={onCancel} className={PILL}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {error && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-sm text-zinc-900 font-medium dark:text-zinc-100"
        >
          {error}
        </p>
      )}
    </div>
  );
}

const messageText = (part: Extract<RenderedPart, { kind: "message" }>) =>
  `${part.to ? `To: ${part.to}\n` : ""}Subject: ${part.subject}\n\n${part.body}`;

export function FillSheetClient({ initial }: { initial: SheetView }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const [applied, setApplied] = useState<Applied[]>([]);
  const [changing, setChanging] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ blank: string; text: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const doneOn = initial.doneOn;
  // Done just now: the day comes from the server on the next load, so it is not guessed here.
  const [doneNow, setDoneNow] = useState(false);
  const [doneState, setDoneState] = useState<"idle" | "sending" | "error">("idle");
  const opened = useRef(false);
  const { sheet } = view;

  // A step in the funnel: the entry and its counts, never a value. The person never waits on it.
  function ping(action: FillAction) {
    void fetch("/api/fill/event", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entry: view.entryId, ref: view.ref, action }),
      keepalive: true,
    }).catch(() => undefined);
  }
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    ping("opened");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function answer(blank: string, value: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/fill/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entry: view.entryId, ref: view.ref, blank, value, applied }),
      });
      const body = (await response.json().catch(() => null)) as {
        view?: SheetView;
        kept?: boolean;
        note?: string | null;
        error?: string;
      } | null;
      if (!response.ok || !body?.view) {
        setError({ blank, text: body?.error ?? "That wasn't saved. Try again." });
        return;
      }
      setView(body.view);
      setApplied((now) => {
        const others = now.filter((a) => a.blank !== blank);
        return body.kept ? others : [...others, { blank, value }];
      });
      setNote(body.note ?? null);
      setChanging((open) => (open === blank ? null : open));
      ping("answered");
    } catch {
      setError({ blank, text: "That wasn't saved. Try again." });
    } finally {
      setBusy(false);
    }
  }

  async function markDone() {
    if (!view.decisionId) return;
    setDoneState("sending");
    const response = await fetch(`/api/decisions/${view.decisionId}/diy-done`, {
      method: "POST",
    }).catch(() => null);
    if (!response?.ok) {
      setDoneState("error");
      return;
    }
    setDoneNow(true);
    setDoneState("idle");
    ping("done");
    router.refresh();
  }

  function saveAsText() {
    const url = URL.createObjectURL(new Blob([sheet.text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${view.entryId}.txt`;
    link.click();
    URL.revokeObjectURL(url);
    ping("saved_text");
  }

  // The values on the sheet, one line each. A value that runs over lines (the fee list) is in the
  // message below, not repeated here.
  const shown = sheet.blanks.filter((b) => b.value !== null && !b.value.includes("\n"));
  const tax = view.about === "tax_year";

  return (
    <section
      data-fill-sheet
      aria-labelledby="fill-title"
      className="flex flex-col gap-5 rounded-xl border border-zinc-200 p-4 dark:border-zinc-900"
    >
      <style>{PRINT_CSS}</style>
      <header className="flex flex-col gap-1">
        <h2 id="fill-title" className="text-lg font-semibold">
          {view.title}
          {view.aboutName ? `: ${view.aboutName}` : ""}
        </h2>
        <div aria-live="polite" data-fill-count className="text-zinc-800 dark:text-zinc-200">
          {view.countLine && <p>{view.countLine}</p>}
          {view.accountLine && <p className="text-sm">{view.accountLine}</p>}
        </div>
        {view.sample && Object.keys(view.asks).length > 0 && (
          <p data-no-print className="text-sm text-zinc-600 dark:text-zinc-400">
            Sample data: nothing you type here is saved.
          </p>
        )}
      </header>

      {sheet.missing.length > 0 && (
        <div
          data-no-print
          className="flex flex-col gap-4 rounded-lg bg-zinc-50 p-3 dark:bg-zinc-900"
        >
          {sheet.missing.map((m) => (
            <Ask
              key={m.blankId}
              missing={m}
              question={m.question}
              busy={busy}
              error={error?.blank === m.blankId ? error.text : null}
              onAnswer={(value) => answer(m.blankId, value)}
            />
          ))}
          {view.sensitive && (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Jane doesn&apos;t keep anything about this company, so it asks again each time.
            </p>
          )}
        </div>
      )}
      {note && (
        <p role="status" data-no-print className="text-sm text-zinc-700 dark:text-zinc-300">
          {note}
        </p>
      )}

      {shown.length > 0 && (
        <ul
          data-values
          className="flex flex-col divide-y divide-zinc-200 text-sm dark:divide-zinc-800"
        >
          {shown.map((b) => {
            const chip = chipOf(b.source, b.asOf, view.today);
            const ask = b.editable ? view.asks[b.id] : undefined;
            return (
              <li key={b.id} className="flex flex-col py-1 sm:flex-row sm:items-center sm:gap-4">
                <span className="text-zinc-600 sm:w-44 sm:shrink-0 dark:text-zinc-400">
                  {b.label}
                </span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{b.value}</span>
                  {chip && (
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">
                      {chip}
                    </span>
                  )}
                  {b.editable && changing !== b.id && (
                    <button
                      type="button"
                      data-no-print
                      onClick={() => {
                        setChanging(b.id);
                        setError(null);
                      }}
                      aria-label={`Change ${b.label}`}
                      className="inline-flex min-h-11 items-center px-1 text-sm font-medium text-zinc-700 hover:underline"
                    >
                      Change
                    </button>
                  )}
                </span>
                {changing === b.id && ask && (
                  <div data-no-print className="w-full">
                    <Ask
                      missing={ask}
                      question={`New value for ${b.label.toLowerCase()}`}
                      busy={busy}
                      error={error?.blank === b.id ? error.text : null}
                      onAnswer={(value) => answer(b.id, value)}
                      onCancel={() => setChanging(null)}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {sheet.parts.map((part, i) => (
        <PartView key={i} part={part} index={i} view={view} tax={tax} onPing={ping} />
      ))}

      <div data-no-print className="flex flex-wrap gap-2">
        <button type="button" onClick={saveAsText} className={PILL}>
          Save as text
        </button>
        <button
          type="button"
          onClick={() => {
            ping("saved_pdf");
            window.print();
          }}
          className={PILL}
        >
          Save as PDF
        </button>
      </div>

      {view.decisionId &&
        (doneOn || doneNow ? (
          <div role="status" className="rounded-lg bg-zinc-50 p-3 dark:bg-zinc-950">
            <p>
              {doneOn
                ? `You marked this ${view.doneWord} on ${dayLabel(doneOn, { year: true })}.`
                : `You marked this ${view.doneWord}.`}
              {/* Marked done: a kindness. Marked sent: only the fact (nothing is counted, nothing promised). */}
              {view.doneWord === "done" && !initial.check && " Nice work."}
              {/* What the person's own transactions say since, as a fact. */}
              {initial.check && (
                <>
                  {" "}
                  <span data-check-line>{initial.check.line}</span>
                </>
              )}
            </p>
            {/* The rule: one short sentence, the rest behind "How Jane checks". */}
            {initial.check && (
              <>
                <p className="mt-1 text-xs text-zinc-500" data-check-rule-short>
                  {initial.check.short}
                </p>
                <details className="mt-1 text-xs text-zinc-500">
                  <summary className="cursor-pointer">How Jane checks</summary>
                  <p className="mt-1" data-check-rule>
                    {initial.check.rule}
                  </p>
                </details>
              </>
            )}
          </div>
        ) : (
          <div data-no-print className="flex flex-col gap-2">
            {doneState === "error" && (
              <p role="alert" className="text-zinc-900 font-medium dark:text-zinc-100">
                That didn&apos;t save. Try again.
              </p>
            )}
            <button
              type="button"
              onClick={markDone}
              disabled={doneState === "sending"}
              className={PRIMARY}
            >
              {view.doneLabel}
            </button>
          </div>
        ))}
    </section>
  );
}

function PartView({
  part,
  index,
  view,
  tax,
  onPing,
}: {
  part: RenderedPart;
  index: number;
  view: SheetView;
  tax: boolean;
  onPing: (action: FillAction) => void;
}) {
  const heading = "text-sm font-semibold";
  switch (part.kind) {
    case "link":
      return (
        <a href={part.url} target="_blank" rel="noreferrer noopener" className={LINK}>
          {part.label} ↗
        </a>
      );
    case "steps":
      return (
        <div className="flex flex-col gap-1">
          <p className={heading}>{part.frame}</p>
          {part.lines.length > 0 && (
            <ol className="list-decimal space-y-1 pl-5">
              {part.lines.map((line) => (
                <li key={line} className="[overflow-wrap:anywhere]">
                  {line}
                </li>
              ))}
            </ol>
          )}
          {part.source && (
            <p className="text-xs text-zinc-600 dark:text-zinc-400 [overflow-wrap:anywhere]">
              {part.source}
            </p>
          )}
        </div>
      );
    case "message": {
      const mail = view.mailto[index];
      return (
        <div className="flex flex-col gap-2">
          {part.to && <p className="text-sm [overflow-wrap:anywhere]">To: {part.to}</p>}
          <p className="text-sm [overflow-wrap:anywhere]">Subject: {part.subject}</p>
          <pre className="border border-zinc-300 p-3 font-sans text-sm whitespace-pre-wrap [overflow-wrap:anywhere] dark:border-zinc-700">
            {part.body}
          </pre>
          <div data-no-print className="flex flex-wrap gap-2">
            <CopyButton text={messageText(part)} label="Copy" onCopied={() => onPing("copied")} />
            {mail && (
              <a href={mail} onClick={() => onPing("mail")} className={PILL}>
                Open in your mail app
              </a>
            )}
          </div>
        </div>
      );
    }
    case "papers":
      return (
        <div className="flex flex-col gap-1">
          <p className={heading}>{part.title}</p>
          {part.rows.length === 0 ? (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">Nothing yet.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {part.rows.map((row) => (
                <li key={row} className="[overflow-wrap:anywhere]">
                  {row}
                </li>
              ))}
            </ul>
          )}
          {part.note && <p className="text-xs text-zinc-600 dark:text-zinc-400">{part.note}</p>}
        </div>
      );
    case "told":
      return (
        <div className="flex flex-col gap-1">
          <p className={heading}>{part.title}</p>
          <ul className="flex flex-col divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
            {part.rows.map((row) => {
              const chip = chipOf(row.source, row.asOf, view.today);
              return (
                <li
                  key={row.key}
                  className="flex flex-col py-1 sm:flex-row sm:items-center sm:gap-4"
                >
                  <span className="text-zinc-600 sm:w-64 sm:shrink-0 dark:text-zinc-400">
                    {row.label}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-medium">{row.value ?? "Not told yet"}</span>
                    {chip && (
                      <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">
                        {chip}
                      </span>
                    )}
                    {tax && view.changeHref && (
                      <a
                        href={view.changeHref}
                        data-no-print
                        aria-label={`${row.value === null ? "Tell Jane" : "Change"}: ${row.label}`}
                        className="inline-flex min-h-11 items-center px-1 text-sm font-medium text-zinc-700 hover:underline"
                      >
                        {row.value === null ? "Tell Jane" : "Change"}
                      </a>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {part.note && <p className="text-xs text-zinc-600 dark:text-zinc-400">{part.note}</p>}
        </div>
      );
    case "fields":
      return (
        <div className="flex flex-col gap-1">
          {part.demoLabel && <DemoAdviceLabel />}
          <p className={heading}>{part.title}</p>
          <ul className="space-y-1 text-sm">
            {part.rows.map((row) => (
              <li key={row.label} className="[overflow-wrap:anywhere]">
                {row.label}
                {row.line ? ` (${row.line})` : ""}
                {row.neverStore ? "" : `: ${row.value ?? "Not told yet"}`}
              </li>
            ))}
          </ul>
        </div>
      );
  }
}

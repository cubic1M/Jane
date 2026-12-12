"use client";

import { useRef, useState } from "react";
import type { TimelineEntry } from "@/lib/case/admin-view";
import type { ShownDecision } from "@/lib/case/decision-words";

// The timeline's rows. Each opens to what the rules made of it and the decision behind it, and
// Previous and Next step through the case one row at a time.

export type Row = TimelineEntry & { iso: string; when: string; channelWords: string | null };

const MUTED = "text-zinc-600 dark:text-zinc-400";
const BUTTON =
  "rounded-full border border-zinc-300 px-4 py-1.5 font-medium disabled:opacity-40 dark:border-zinc-700";

export function TimelineRows({ rows, openAt = null }: { rows: Row[]; openAt?: number | null }) {
  const [open, setOpen] = useState<number | null>(openAt);
  const items = useRef<(HTMLLIElement | null)[]>([]);
  const step = (to: number) => {
    setOpen(to);
    // The row's own top, just under the buttons.
    requestAnimationFrame(() => items.current[to]?.scrollIntoView({ block: "start" }));
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      {/* Stays at the top while a long case is stepped through, on a phone especially. */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 bg-background py-2">
        <button
          type="button"
          className={BUTTON}
          disabled={open === null || open === 0}
          onClick={() => step(open! - 1)}
        >
          Previous
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={open === rows.length - 1}
          onClick={() => step(open === null ? 0 : open + 1)}
        >
          Next
        </button>
        <span className={MUTED} aria-live="polite">
          {open === null ? "Step through the case" : `${open + 1} of ${rows.length}`}
        </span>
      </div>
      <ol className="flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800">
        {rows.map((row, i) => (
          <li
            key={row.seq ?? `${row.iso}-${i}`}
            ref={(el) => {
              items.current[i] = el;
            }}
            className="flex scroll-mt-16 flex-col gap-1 py-2"
          >
            <button
              type="button"
              className="flex items-start justify-between gap-3 text-left font-medium"
              aria-expanded={open === i}
              onClick={() => setOpen(open === i ? null : i)}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{row.words}</span>
              <span aria-hidden="true" className={MUTED}>
                {open === i ? "−" : "+"}
              </span>
            </button>
            <span className={`flex flex-wrap gap-x-2 text-xs ${MUTED}`}>
              <time dateTime={row.iso}>{row.when}</time>
              {row.channelWords && <span>· {row.channelWords}</span>}
              {row.step !== null && <span>· Step {row.step}</span>}
              {row.messageId && (
                <a href={`#message-${row.messageId}`} className="font-medium underline">
                  Message
                </a>
              )}
            </span>
            {open === i && <Detail row={row} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Detail({ row }: { row: Row }) {
  return (
    <div className="mt-2 flex flex-col gap-4 rounded-xl bg-zinc-50 p-4 dark:bg-zinc-900">
      {row.decision && <DecisionDetail decision={row.decision} />}
      {row.noRecord && <p className={MUTED}>No record was kept of this decision.</p>}
      {row.unshown && <p className={MUTED}>This record can&apos;t be shown.</p>}
      {row.rule && (
        <div className="flex flex-col gap-1">
          <h3 className="font-semibold">What changed</h3>
          <p>{row.rule.reason}.</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className={MUTED}>Before</dt>
            <dd>{row.rule.before}</dd>
            <dt className={MUTED}>After</dt>
            <dd>{row.rule.after}</dd>
            <dt className={MUTED}>Set off</dt>
            <dd className="flex flex-col">
              {row.rule.setOff.length
                ? row.rule.setOff.map((effect) => <span key={effect}>{effect}</span>)
                : "Nothing"}
            </dd>
          </dl>
        </div>
      )}
      {!row.rule && <p className={MUTED}>Nothing changed on the case.</p>}
    </div>
  );
}

function DecisionDetail({ decision }: { decision: ShownDecision }) {
  const { ai } = decision;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold">{decision.question}</h3>
        <p>
          <span className={MUTED}>Decided by</span> {decision.by}
        </p>
        <p>
          <span className={MUTED}>Because</span> {decision.why.join("; ")}.
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <h4 className="font-semibold">Options</h4>
        <ul className="flex flex-col gap-1" aria-label="Options">
          {decision.options.map((o) => (
            <li key={o.words} className="flex flex-col sm:flex-row sm:gap-2">
              <span className={o.chosen ? "font-semibold" : o.ruledOutBy ? MUTED : ""}>
                {o.chosen ? "✓ " : ""}
                {o.words}
              </span>
              <span className={MUTED}>
                {o.chosen ? "Chosen" : o.ruledOutBy ? `Ruled out: ${o.ruledOutBy}` : "Was open"}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {decision.facts.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="font-semibold">The situation</h4>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {decision.facts.map((f) => (
              <div key={f.label} className="contents">
                <dt className={MUTED}>{f.label}</dt>
                <dd className="[overflow-wrap:anywhere]">{f.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {ai && (
        <div className="flex flex-col gap-1">
          <h4 className="font-semibold">The AI step</h4>
          <p>{ai.used}.</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className={MUTED}>Model</dt>
            <dd className="[overflow-wrap:anywhere]">{ai.model}</dd>
            <dt className={MUTED}>Took</dt>
            <dd>{ai.took}</dd>
            {ai.tokens && (
              <>
                <dt className={MUTED}>Tokens</dt>
                <dd>{ai.tokens}</dd>
              </>
            )}
            {ai.passed.length > 0 && (
              <>
                <dt className={MUTED}>Passed</dt>
                <dd>{ai.passed.join(", ")}</dd>
              </>
            )}
            {ai.failed.length > 0 && (
              <>
                <dt className={MUTED}>Failed</dt>
                <dd>{ai.failed.join(", ")}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}

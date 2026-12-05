import { CARD } from "@/components/card";
import { CHANNEL_WORDS, type TimelineEntry, type TimelineStep } from "@/lib/case/admin-view";
import { momentWithZone } from "@/lib/case/when";

// What happened on this action, in order, read from its log. Read only: nothing here changes it.

export function CaseTimeline({
  entries,
  steps,
  timeZone,
}: {
  entries: TimelineEntry[];
  steps: TimelineStep[];
  // The admin's own.
  timeZone: string;
}) {
  if (entries.length === 0) return null;
  return (
    <section className={CARD} aria-labelledby="timeline-heading" data-case-timeline="">
      <h2 id="timeline-heading" className="font-semibold">
        Timeline
      </h2>
      {steps.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-sm">
          {steps.map((s) => (
            <li
              key={s.position}
              className="rounded-full border border-zinc-300 px-3 py-1 dark:border-zinc-700"
            >
              <span className="font-medium">Step {s.position}</span> ·{" "}
              {CHANNEL_WORDS[s.channel] ?? s.channel} · {s.status}
              {/* Only when the result says more than the status does. */}
              {s.result && s.result !== s.status ? ` (${s.result.replaceAll("_", " ")})` : ""}
            </li>
          ))}
        </ul>
      )}
      <ol className="flex flex-col divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
        {entries.map((e) => (
          <li key={e.seq} className="flex flex-col gap-1 py-2">
            <span className="font-medium [overflow-wrap:anywhere]">{e.words}</span>
            <span className="flex flex-wrap gap-x-2 text-xs text-zinc-600 dark:text-zinc-400">
              <time dateTime={e.at.toISOString()}>{momentWithZone(e.at, timeZone)}</time>
              {e.channel && <span>· {CHANNEL_WORDS[e.channel] ?? e.channel}</span>}
              {e.step !== null && <span>· Step {e.step}</span>}
              {e.messageId && (
                <a href={`#message-${e.messageId}`} className="font-medium underline">
                  Message
                </a>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

import { CARD } from "@/components/card";
import { CHANNEL_WORDS, type TimelineEntry, type TimelineStep } from "@/lib/case/admin-view";
import { momentWithZone } from "@/lib/case/when";
import { TimelineRows } from "./timeline-rows";

// What happened on this action, in order, read from its log, with why each step went the way it
// did. Read only: nothing here changes it.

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
      <TimelineRows
        rows={entries.map((e) => ({
          ...e,
          iso: e.at.toISOString(),
          when: momentWithZone(e.at, timeZone),
          channelWords: e.channel ? (CHANNEL_WORDS[e.channel] ?? e.channel) : null,
        }))}
      />
    </section>
  );
}

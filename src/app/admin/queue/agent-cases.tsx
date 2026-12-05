import Link from "next/link";
import { TEAM_STATUS_LABELS } from "@/lib/action-status";
import type { AgentCase } from "@/lib/case/admin-view";
import { momentWithZone } from "@/lib/case/when";

// What the agent is working on, apart from the team's queue: each open case's last event and what
// happens next, with a clear mark on any that nothing will wake. Read only.

export function AgentCases({ cases, timeZone }: { cases: AgentCase[]; timeZone: string }) {
  if (cases.length === 0) return null;
  const when = (at: Date) => momentWithZone(at, timeZone);
  const stuck = cases.filter((c) => c.next.missing).length;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="agent-heading" data-agent-cases="">
      <h2 id="agent-heading" className="text-xl font-semibold">
        With the agent
      </h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {cases.length === 1 ? "1 open case" : `${cases.length} open cases`}
        {stuck > 0 ? `, ${stuck} with no wake-up` : ""}. Not the team&apos;s to work unless the
        agent passes it on.
      </p>
      <ul className="flex flex-col gap-2">
        {cases.map((c) => (
          <li key={c.id}>
            <Link
              href={`/admin/actions/${c.id}`}
              className={`flex flex-col gap-1 rounded-xl p-4 text-sm hover:bg-zinc-50 dark:hover:bg-zinc-900 ${
                // A case nothing will wake stands out in weight and words (the design is monochrome).
                c.next.missing
                  ? "border-4 border-current"
                  : "border border-zinc-200 dark:border-zinc-800"
              }`}
            >
              <span className="flex flex-wrap justify-between gap-2">
                <span className="text-base font-semibold">{c.title}</span>
                <span>{TEAM_STATUS_LABELS[c.status]}</span>
              </span>
              <span className="text-zinc-600 [overflow-wrap:anywhere] dark:text-zinc-400">
                {c.email}
              </span>
              <span>
                <span className="font-medium">Last:</span>{" "}
                {c.last ? `${c.last.words} · ${when(c.last.at)}` : "nothing logged yet"}
              </span>
              {c.next.missing ? (
                <span className="self-start border-2 border-current px-2 py-1 font-bold">
                  Next: {c.next.words}
                </span>
              ) : (
                <span>
                  <span className="font-medium">Next:</span> {c.next.words}
                  {c.next.at ? ` · ${when(c.next.at)}` : ""}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

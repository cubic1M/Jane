import Link from "next/link";
import { CASE_IDS_SHOWN, CASE_JOB_OVERDUE_MINUTES } from "@/config/case";
import type { CaseChecks, DecisionChecks } from "@/lib/case/invariants";

// What must hold of the agent's cases and of their decision records, with the ids of any where it
// doesn't (src/lib/case/invariants.ts). Ids only; each leads to its action page.

function Check({ title, ids, ok }: { title: string; ids: string[]; ok: string }) {
  if (ids.length === 0) {
    return (
      <li className="px-4 py-3">
        <span className="font-medium">{title}:</span> {ok}
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      {/* A failed check shows in words and weight (the design is monochrome). */}
      <span className="self-start border-2 border-current px-2 py-1 font-semibold" role="alert">
        {title}: {ids.length}
      </span>
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {ids.slice(0, CASE_IDS_SHOWN).map((id) => (
          <li key={id}>
            <Link href={`/admin/actions/${id}`} className="underline">
              {id}
            </Link>
          </li>
        ))}
        {ids.length > CASE_IDS_SHOWN && <li>and {ids.length - CASE_IDS_SHOWN} more</li>}
      </ul>
    </li>
  );
}

export function CaseHealth({
  checks,
  decisions,
}: {
  checks: CaseChecks;
  // Null: the checks couldn't be run.
  decisions?: DecisionChecks | null;
}) {
  return (
    <section className="flex flex-col gap-2" aria-labelledby="cases-heading" data-case-checks="">
      <h2 id="cases-heading" className="text-xl font-semibold">
        Agent cases
      </h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {checks.waiting === 1 ? "1 open case" : `${checks.waiting} open cases`} for the agent to
        move. Cases waiting on the person aren&apos;t counted.
      </p>
      <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
        <Check
          title="Nothing will wake it"
          ids={checks.withoutWakeUp}
          ok="every open case has its next step set"
        />
        <Check
          title="Log doesn't add up to the action"
          ids={checks.offLog}
          ok="every log replays to its action"
        />
        {decisions === null && (
          <li className="px-4 py-3">
            <span className="font-medium">Decision record checks:</span> couldn&apos;t be run
          </li>
        )}
        {decisions && (
          <>
            <Check
              title="A choice without its record"
              ids={decisions.unrecorded}
              ok="every choice has one record that matches it"
            />
            <Check
              title="A record chose something ruled out"
              ids={decisions.choseRuledOut}
              ok="every record chose an open option"
            />
            <Check
              title="Records missing a number"
              ids={decisions.numberGaps}
              ok="every case's records run 1, 2, 3"
            />
            <Check
              title="A record had to be trimmed"
              ids={decisions.trimmed}
              ok="every record was kept whole"
            />
          </>
        )}
        {checks.manyWakeUps.length > 0 && (
          <Check title="Woken more than once" ids={checks.manyWakeUps} ok="" />
        )}
        <li className="px-4 py-3">
          <span className="font-medium">Overdue jobs:</span>{" "}
          {checks.overdueJobs === 0
            ? "none"
            : `${checks.overdueJobs} more than ${CASE_JOB_OVERDUE_MINUTES} minutes past due`}
        </li>
      </ul>
    </section>
  );
}

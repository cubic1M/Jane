import { GATE_ONE, type GateOneConfig } from "@/config/gate-one";
import { GATE_ONE_NUMBERS } from "@/lib/gate-one";
import type { GateOneView } from "@/lib/gate-one-sql";
import {
  APPROVED_BELOW_TARGET,
  countingWords,
  countWords,
  definitions,
  GATE_ONE_INVALID,
  GATE_ONE_UNSET,
  numberNames,
  passWords,
  sideLines,
  targetWords,
} from "@/lib/gate-one-words";
import { OwnAiForm } from "./own-ai-form";

const NOTE = "text-sm text-zinc-600 dark:text-zinc-400";

// Gate 1 on /admin/metrics (spec step 299): each number with n of N, its target and whether it is
// met, then the pass rule's answer. When #2 isn't met, that comes first. No numbers until the
// founders set both days in src/config/gate-one.ts.
export function GateOneBlock({
  view,
  config = GATE_ONE,
}: {
  view: GateOneView;
  config?: GateOneConfig;
}) {
  return (
    <section data-gate-one="" className="flex flex-col gap-2">
      <h2 className="text-xl font-semibold">Gate 1</h2>
      {view.kind === "set" ? (
        <Numbers view={view} config={config} />
      ) : (
        <p data-gate-one-days="" className="text-sm font-medium">
          {view.kind === "unset" ? GATE_ONE_UNSET : GATE_ONE_INVALID}
        </p>
      )}
      <h3 className="mt-2 text-base font-semibold">Add a #6 entry</h3>
      <p className={NOTE}>
        How many linked people you asked in conversation whether they&apos;d let their own AI act on
        a Jane account, how many said yes, and the date you asked. Only the two numbers and the date
        are kept, and the latest entry counts.
      </p>
      <OwnAiForm />
      <h3 className="mt-2 text-base font-semibold">What each number counts</h3>
      <dl className="flex flex-col gap-2 text-sm">
        {definitions(config).map(({ name, words }) => (
          <div key={name}>
            <dt className="font-medium">{name}</dt>
            <dd className="text-zinc-600 dark:text-zinc-400">{words}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Numbers({
  view,
  config,
}: {
  view: Extract<GateOneView, { kind: "set" }>;
  config: GateOneConfig;
}) {
  const names = numberNames(config);
  const targets = targetWords(config);
  const counts = countWords(view);
  return (
    <>
      {!view.met.approved && (
        <p data-gate-one-first="" className="text-sm font-semibold">
          {APPROVED_BELOW_TARGET}
        </p>
      )}
      <p className={NOTE}>{countingWords(view)}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              {["Number", "Count", "Target", "Met"].map((h) => (
                <th key={h} scope="col" className="py-2 pr-4 text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {GATE_ONE_NUMBERS.map((key) => (
              <tr key={key} className="border-t border-zinc-200 dark:border-zinc-800">
                <th scope="row" className="py-2 pr-4 text-left font-medium">
                  {names[key]}
                </th>
                <td className="py-2 pr-4">{counts[key]}</td>
                <td className="py-2 pr-4">{targets[key]}</td>
                <td className="py-2 pr-4">{view.met[key] ? "Yes" : "No"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p data-gate-one-answer="" className="text-sm font-semibold">
        {passWords(view, config)}
      </p>
      <ul className={`list-disc pl-5 ${NOTE}`}>
        {sideLines(view, config).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </>
  );
}

import { formatCents, formatWholeDollars } from "@/lib/money";
import { taxFactSpec, type FactOrigin } from "@/config/tax-facts";
import type { FactRef } from "@/planning/tax-engine/trace";
import type { TaxEstimateView } from "@/lib/tax-estimate";
import { buildCredits, cardsIn, type CreditCard, type CreditState } from "@/lib/tax-credits-view";

// The credits and deductions Jane checked, in four plain states (Tax T25, the founder's item 3): counted
// in the estimate, may fit, can't tell yet, doesn't fit. Every card opens to why, what would settle it,
// the facts it used and the source. Estimates and hedged "may" sentences only.

const GROUPS: { state: CreditState; title: string; hint: string }[] = [
  { state: "counted", title: "In your estimate", hint: "Counted in the total." },
  { state: "may_fit", title: "May fit", hint: "Not added to the total." },
  { state: "cant_tell", title: "Can't tell yet", hint: "Jane needs one thing." },
  { state: "doesnt_fit", title: "Doesn't fit this year", hint: "The reason is one line." },
];

const ORIGIN: Record<FactOrigin, string> = {
  answer: "your answer",
  document: "a form you gave",
  connector: "a linked account",
  transaction: "your transactions",
  legacy: "an earlier answer",
};

const factValue = (f: FactRef) => {
  const v = f.value;
  if (v === true) return "yes";
  if (v === false) return "no";
  if (v === null || v === undefined) return "not known";
  if (typeof v === "number" && taxFactSpec(f.key).type === "cents") return formatCents(v);
  return String(v).replaceAll("_", " ");
};

function Card({ card }: { card: CreditCard }) {
  return (
    <li className="border-t border-zinc-200 first:border-0 dark:border-zinc-800">
      <details data-credit={card.ruleId} data-state={card.state}>
        <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2">
          <span className="[overflow-wrap:anywhere]">{card.name}</span>
          <span className="whitespace-nowrap text-sm">
            {card.state === "counted"
              ? formatWholeDollars(card.countedCents)
              : card.state === "doesnt_fit"
                ? ""
                : (card.range ?? "")}
          </span>
        </summary>
        <div className="flex flex-col gap-2 pb-3 text-sm">
          <p>{card.reason}</p>
          {card.need && (
            <p>
              {card.state === "cant_tell" ? "Jane needs: " : "To settle it: "}
              {card.need}
              {card.moreNeeded > 0 && `, and ${card.moreNeeded} more after that`}.
            </p>
          )}
          {card.facts.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-zinc-600 dark:text-zinc-400">
              {card.facts.map((f) => (
                <li key={`${f.member}/${f.key}`}>
                  {taxFactSpec(f.key).label}: {factValue(f)}
                  {f.origin ? `, from ${ORIGIN[f.origin]}` : ""}
                </li>
              ))}
            </ul>
          )}
          <a
            href={card.source.url}
            rel="noreferrer"
            className="self-start text-xs underline underline-offset-2 hover:no-underline"
          >
            {card.source.title}
          </a>
        </div>
      </details>
    </li>
  );
}

export function CreditsSection({ view }: { view: TaxEstimateView }) {
  const credits = buildCredits(view);
  return (
    <section aria-labelledby="credits-heading" className="flex flex-col gap-3">
      <h3 id="credits-heading" className="text-base font-semibold">
        Credits and deductions Jane checked
      </h3>
      {credits.empty ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Jane has no credit rules for {credits.year} to check yet.
        </p>
      ) : (
        <>
          {credits.couldChangeCents > 0 && (
            <p className="text-sm">
              If the ones that may fit do, your estimate could change by up to about{" "}
              {formatWholeDollars(credits.couldChangeCents)}.
            </p>
          )}
          {GROUPS.map((g) => {
            const cards = cardsIn(credits, g.state);
            if (cards.length === 0) return null;
            const list = (
              <ul className="flex flex-col" aria-label={g.title}>
                {cards.map((c) => (
                  <Card key={c.ruleId} card={c} />
                ))}
              </ul>
            );
            return g.state === "doesnt_fit" ? (
              <details key={g.state}>
                <summary className="cursor-pointer text-sm font-medium underline underline-offset-2">
                  {g.title} ({cards.length})
                </summary>
                {list}
              </details>
            ) : (
              <div key={g.state} className="flex flex-col gap-1">
                <h4 className="text-sm font-medium">
                  {g.title} ({cards.length}){" "}
                  <span className="font-normal text-zinc-600 dark:text-zinc-400">{g.hint}</span>
                </h4>
                {list}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

import { formatCents } from "@/lib/money";
import type { TaxEstimateView } from "@/lib/tax-estimate";
import {
  buildLadder,
  correctionsFor,
  type LadderItem,
  type LadderRow,
  type LadderSource,
} from "@/lib/tax-ladder";
import { FixForm, LadderFeedback, LeaveOutButton, UndoOne } from "./ladder-fix";

// The estimate as a ladder a person can read from top to bottom and open line by line (Tax T24):
// what came in, what comes off, what is taxed, the tax, credits, what was already paid, and what is
// owed or coming back. Every number is the estimator's own (src/lib/tax-ladder.ts); a line opens in
// place to what is inside it, and each line and item says "This is wrong" where it is.

const PAYERS_SHOWN = 12;
const SIGN = { add: "+", less: "−", subtotal: "=" } as const;

const money = (cents: number) => (cents < 0 ? `−${formatCents(-cents)}` : formatCents(cents));

function Source({ source }: { source: LadderSource }) {
  return (
    <a
      href={source.url}
      rel="noreferrer"
      className="underline underline-offset-2 hover:no-underline"
    >
      IRS figure for {source.year}: {source.where}
    </a>
  );
}

function Item({ item, rowId }: { item: LadderItem; rowId: LadderRow["id"] }) {
  const kind =
    item.key === "wages" ? "wages" : item.key === "self_employment" ? "self_employed" : undefined;
  return (
    <li className="flex flex-col gap-1 border-t border-zinc-200 pt-2 first:border-0 first:pt-0 dark:border-zinc-800">
      <div className="flex items-baseline justify-between gap-3">
        <span className="[overflow-wrap:anywhere]">{item.label}</span>
        <span className="whitespace-nowrap">{money(item.cents)}</span>
      </div>
      {item.note && <p className="text-xs text-zinc-600 dark:text-zinc-400">{item.note}</p>}
      {item.source && (
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          <Source source={item.source} />, read {item.source.checkedOn}
        </p>
      )}
      {item.fix && <FixForm fix={item.fix} kind={kind} key={`${rowId}:${item.key}`} />}
    </li>
  );
}

function How({ row, rows }: { row: LadderRow; rows: LadderRow[] }) {
  const of = (id: LadderRow["id"]) => rows.find((r) => r.id === id)?.cents ?? 0;
  const text: Partial<Record<LadderRow["id"], string>> = {
    agi: `${formatCents(of("income"))} came in, less ${formatCents(of("adjustments"))} that comes off first.`,
    taxable: `${formatCents(of("agi"))} adjusted income, less ${formatCents(of("deductions"))} of deductions.`,
    total_tax: `${formatCents(of("tax"))} income tax, plus ${formatCents(of("other_taxes"))} of other taxes, less ${formatCents(of("credits"))} of credits.`,
    result: `${formatCents(of("total_tax"))} of tax, against ${formatCents(of("paid"))} already paid.`,
  };
  return <p className="text-xs text-zinc-600 dark:text-zinc-400">{text[row.id]}</p>;
}

export function LadderSection({ view }: { view: TaxEstimateView }) {
  const ladder = buildLadder(view);
  const { payers } = view.soFar;
  return (
    <section aria-labelledby="ladder-heading" className="flex flex-col gap-3">
      <h3 id="ladder-heading" className="text-base font-semibold">
        How it adds up
      </h3>
      <LadderFeedback>
        <ol className="flex flex-col">
          {ladder.rows.map((row) => {
            const pointed = correctionsFor(view.corrections, row.id);
            const rowLevelFix =
              row.fixes.includes("deduction") && !row.items.some((i) => i.fix) ? "deduction" : null;
            return (
              <li key={row.id} className="border-t border-zinc-200 dark:border-zinc-800">
                <details className="group" data-ladder-row={row.id}>
                  <summary
                    className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 py-2 ${
                      row.kind === "subtotal" ? "font-semibold" : ""
                    }`}
                  >
                    <span>
                      <span aria-hidden="true" className="inline-block w-5 text-zinc-500">
                        {SIGN[row.kind]}
                      </span>
                      {row.label}
                    </span>
                    <span className="whitespace-nowrap">{formatCents(row.cents)}</span>
                  </summary>
                  <div className="flex flex-col gap-3 pb-3 pl-5 text-sm">
                    {row.kind === "subtotal" && <How row={row} rows={ladder.rows} />}
                    {row.items.length > 0 && (
                      <ul className="flex flex-col gap-2">
                        {row.items.map((i) => (
                          <Item key={i.key} item={i} rowId={row.id} />
                        ))}
                      </ul>
                    )}
                    {row.source && row.items.every((i) => !i.source) && (
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">
                        <Source source={row.source} />, read {row.source.checkedOn}
                      </p>
                    )}
                    {row.id === "income" && payers.length > 0 && (
                      <details>
                        <summary className="cursor-pointer font-medium underline underline-offset-2">
                          The deposits Jane counted ({payers.length})
                        </summary>
                        <ul className="mt-2 flex flex-col gap-2" aria-label="Who paid you">
                          {payers.slice(0, PAYERS_SHOWN).map((p) => (
                            <li
                              key={p.key}
                              className="flex flex-wrap items-center justify-between gap-2"
                            >
                              <span className="[overflow-wrap:anywhere]">
                                {p.label}, {formatCents(p.cents)}
                              </span>
                              <LeaveOutButton payerKey={p.key} label={p.label} />
                            </li>
                          ))}
                        </ul>
                        {payers.length > PAYERS_SHOWN && (
                          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                            The {PAYERS_SHOWN} biggest of {payers.length}.
                          </p>
                        )}
                        <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
                          Not income: a refund, pay from another year, or money that is not yours.
                          It leaves this year&apos;s income.
                        </p>
                      </details>
                    )}
                    {rowLevelFix && <FixForm fix={rowLevelFix} />}
                    {row.id === "income" && !row.items.some((i) => i.key === "wages") && (
                      <FixForm fix="income_amount" kind="wages" label="Some pay is missing" />
                    )}
                    {row.id === "income" && !row.items.some((i) => i.key === "self_employment") && (
                      <FixForm
                        fix="income_amount"
                        kind="self_employed"
                        label="Some self-employment income is missing"
                      />
                    )}
                    {row.id === "paid" && !row.items.some((i) => i.fix === "withheld") && (
                      <FixForm fix="withheld" />
                    )}
                    {row.id === "paid" && !row.items.some((i) => i.fix === "paid") && (
                      <FixForm fix="paid" />
                    )}
                    {pointed.length > 0 && (
                      <ul className="flex flex-col gap-2" aria-label="What you pointed out here">
                        {pointed.map((c) => (
                          <li
                            key={c.id}
                            className="flex flex-wrap items-center justify-between gap-2"
                          >
                            <span className="[overflow-wrap:anywhere]">
                              {c.kind === "not_income" ? `${c.label}: not income` : c.label}
                              {c.cents !== null && `, ${formatCents(c.cents)}`}
                            </span>
                            <UndoOne id={c.id} label={c.label} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ol>
      </LadderFeedback>
      {!ladder.withholdingKnown && (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Jane can see your pay but not what was withheld from it, so the ladder stops at the tax.
        </p>
      )}
    </section>
  );
}

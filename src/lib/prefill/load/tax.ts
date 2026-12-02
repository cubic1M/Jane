import { taxFactSpec } from "@/config/tax-facts";
import type { PrismaClient } from "@/generated/prisma/client";
import { db as defaultClient } from "@/lib/db";
import { dayLabel } from "@/lib/day-label";
import { TOLD_TAX_KEYS } from "@/lib/prefill/paths";
import type { Loaded } from "@/lib/prefill/load/shared";
import type { Context, PaperRow } from "@/lib/prefill/types";
import { fact } from "@/planning/tax-engine/facts";
import { formPayer } from "@/planning/tax-documents";
import { loadTaxHousehold } from "@/lib/tax-facts/load";
import { loadTaxForms } from "@/lib/tax-organizer";

// The tax-year loader (design note D3 and E): for one tax year, the papers the person may be asked
// for (the organizer's expected forms, over their transactions and loans) and the answers the tax
// record already holds under the keys the "what you told Jane" part lists. Read only: a Change goes
// through the existing tax door, not through here. Nothing about a person's Social Security number
// is read or asked.

// How a stored answer reads to a person. A yes or no stays a yes or no (the filler's own words for
// a boolean); a choice reads as its label; a number as itself.
const WORDS: Record<string, Record<string, string>> = {
  "filing.status": {
    single: "Single",
    married_joint: "Married, filing together",
    married_separate: "Married, filing separately",
    head_of_household: "Head of household",
  },
  "person.degree_program": { undergrad: "Undergraduate", grad: "Graduate" },
};

// "answer" and "legacy" are the person's own words (told, or copied from the older stores that held
// what they told Jane); anything read from a document, a connector or a transaction is the bank's.
const TOLD_ORIGINS: readonly (string | null)[] = ["answer", "legacy"];

export async function loadTaxContext(
  userId: string,
  year: number,
  { client = defaultClient, now = new Date() }: { client?: PrismaClient; now?: Date } = {},
): Promise<Loaded> {
  const household = await loadTaxHousehold(userId, year, { client, now });
  const forms = await loadTaxForms(userId, year, { client, now });

  const context: Context = { "tax.year": { value: String(year), source: "bank" } };
  for (const key of TOLD_TAX_KEYS) {
    const held = fact<unknown>(household, key);
    const value = held.value;
    if (value === null || held.status === "unknown") continue;
    const words = WORDS[key]?.[String(value)];
    const spec = taxFactSpec(key);
    const shown =
      words ??
      (spec.type === "boolean" && typeof value === "boolean"
        ? value
        : typeof value === "string" || typeof value === "number"
          ? String(value)
          : null);
    if (shown === null) continue;
    context[`told.${key}`] = {
      value: shown,
      source: TOLD_ORIGINS.includes(held.origin) ? "told" : "bank",
      ...(held.asOf ? { asOf: held.asOf } : {}),
    };
  }

  const rows: PaperRow[] = forms.forms.map((f) => ({
    form: f.form,
    payer: f.from ? formPayer(f.from) : null,
    usual: /^\d{4}-\d{2}-\d{2}$/.test(f.by) ? dayLabel(f.by, { year: true }) : null,
  }));
  if (rows.length > 0) context["papers.rows"] = { value: rows, source: "bank" };

  // The year is what the sheet is about, for its heading.
  return { context, subject: null, aboutName: String(year) };
}

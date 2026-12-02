// Switches for the prefill system (src/lib/prefill/). Each says, for real accounts and for sample
// data, whether a part of a sheet shows.
//
// Real accounts get the papers list and what they told Jane, with no form lines and no "filled N of
// M", until a lawyer has read the form mapping and the founder says so. Sample data shows it under
// the demo-advice label (src/config/advice.ts).
export const TAX_FORM_MAPPING = { realAccounts: false, sample: true } as const;

// Whether the fill sheet (src/components/fill-sheet.tsx) replaces the old do-it-yourself kit on
// /report/[findingId], and whether /fill/[entry]/[ref] opens. Off for real accounts until the
// manager turns it on after a walk: a real person sees today's kit. On for sample data.
export const PREFILL_SHEET = { realAccounts: false, sample: true } as const;

export const PREFILL_FLAGS = { TAX_FORM_MAPPING, PREFILL_SHEET } as const;

// Whether the sheet is on for a person, by whether they are on sample data.
export const sheetOn = (sample: boolean): boolean =>
  PREFILL_SHEET[sample ? "sample" : "realAccounts"];

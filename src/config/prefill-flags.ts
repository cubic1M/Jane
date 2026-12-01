// Switches for the prefill system (src/lib/prefill/). Each says, for real accounts and for sample
// data, whether a part of a sheet shows.
//
// Real accounts get the papers list and what they told Jane, with no form lines and no "filled N of
// M", until a lawyer has read the form mapping and the founder says so. Sample data shows it under
// the demo-advice label (src/config/advice.ts).
export const TAX_FORM_MAPPING = { realAccounts: false, sample: true } as const;

export const PREFILL_FLAGS = { TAX_FORM_MAPPING } as const;

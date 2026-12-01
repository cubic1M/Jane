import type { Blank, Entry } from "@/lib/prefill/types";

// Prefill entry 3 (design note D3): for a tax year, the papers the person may be asked for and the
// answers they gave Jane, each with where it came from. A real account gets only those two parts:
// no form, no line numbers, no "filled N of M" (the form-mapping part is behind TAX_FORM_MAPPING,
// src/config/prefill-flags.ts, off for real accounts until a lawyer has read it). A form number
// appears only inside a row of the papers list, which says "may be asked for". The person's Social
// Security number is never asked or kept.
const told = (id: string, label: string, key: string): Blank => ({
  id,
  label,
  fill: [{ from: "context", path: `told.${key}` }],
  required: false,
});

export const taxPapersAndAnswers: Entry = {
  id: "tax-papers-and-answers",
  version: 1,
  title: "Papers and answers for a tax year",
  kind: "form",
  about: "tax_year",
  leadsFrom: { taxRuleIds: ["aotc", "llc"] },
  blanks: [
    told("filing_status", "How you file taxes", "filing.status"),
    told("half_time", "You study at least half time", "person.half_time"),
    told("degree_program", "Your degree program", "person.degree_program"),
    told("years_before", "Years of college before this one", "person.postsecondary_years_before"),
    told(
      "years_claimed",
      "Years you have claimed the American opportunity credit",
      "person.aotc_years_claimed",
    ),
    {
      id: "ssn",
      label: "Social Security number: type this yourself",
      fill: [],
      required: false,
      neverStore: true,
    },
  ],
  parts: [
    { kind: "papers", title: "Papers you may be asked for" },
    {
      kind: "told",
      title: "What you told Jane",
      note: "These come from what you told Jane and your bank data. Your own documents may show something different.",
      keys: [
        "filing.status",
        "person.half_time",
        "person.degree_program",
        "person.postsecondary_years_before",
        "person.aotc_years_claimed",
      ],
    },
    {
      kind: "fields",
      title: "Where these answers may go on the credit's form",
      flag: "TAX_FORM_MAPPING",
      // Lines are read from the year's own form (URL and read date kept with them) by whoever turns
      // the mapping on, never from memory: null until then.
      fields: [
        { blank: "filing_status", line: null },
        { blank: "half_time", line: null },
        { blank: "degree_program", line: null },
        { blank: "years_before", line: null },
        { blank: "years_claimed", line: null },
        { blank: "ssn", line: null },
      ],
    },
  ],
  check: { kind: "papers_in_hand" },
};

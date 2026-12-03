import { describe, expect, it } from "vitest";
import { PREFILL_CATALOG, entryById, entryForFinding } from "@/config/prefill";
import { RECORD_FACTS, isRecordFactKey } from "@/config/record-facts";
import { isTaxFactKey } from "@/config/tax-facts";
import { ACTION_FOR_FINDING } from "@/lib/cards";
import { checkGuardrails } from "@/lib/guardrails";
import { fill } from "@/lib/prefill/fill";
import { CONTEXT_PATHS } from "@/lib/prefill/paths";
import type { Cond, Entry, Part, Sheet } from "@/lib/prefill/types";
import { tellsThemToAct } from "@/lib/real-account-text";
import {
  harborContext,
  lena,
  marcus,
  noor,
  owen,
  priya,
  readerOf,
} from "@/lib/prefill/__fixtures__/people";

// The catalog's rules (design note, section D): every entry is checked the same way, so a new fix
// that reuses existing paths needs no new code and cannot slip a bad word or a dangling blank in.

// Words a sheet's own voice never uses. "claimed" (a fact: "years you have claimed the credit") is
// allowed, "claim" and "claiming" are not.
const BANNED: [string, RegExp][] = [
  ["you should", /\byou should\b/i],
  ["you need", /\byou need\b/i],
  ["must", /\bmust\b/i],
  ["claim", /\bclaim(?:s|ing)?\b/i],
  ["deduct", /\bdeduct/i],
  ["guarantee", /\bguarantee/i],
  ["will get back", /\bwill get back\b/i],
  ["qualif*", /\bqualif/i],
  ["eligib*", /\beligib/i],
  ["entitle*", /\bentitle/i],
  ["owe", /\bowe\b/i],
];
// Where the verb is an instruction, which only a steps part may give. A letter's "Please cancel" is
// the person's own words to a company, so messages are not held to these two.
const IMPERATIVE_WORDS: [string, RegExp][] = ["cancel", "file", "elect"].map((word) => [
  word,
  new RegExp(`(?:^|[.!?:]\\s+|\\bto\\s+)${word}\\b`, "i"),
]);
const FORM_NUMBER = /\bForm\s+\d{3,4}\b|\b\d{4}-[A-Z]\b|\bW-2\b|\b1099\b/;
const IMPERATIVE_FIRST =
  /^(?:sign|open|keep|copy|tap|check|call|go|send|press|choose|select|add|cancel|file|claim|elect|ask|paste|use|pay|move|switch|transfer|enter|click|visit|log|read|save|find|take|make|contact|write|submit|fill|change|review|confirm|remove|delete|stop|start|set|turn|try|look|wait|report|download|print|bring|get|give|let|put|show|tell|update)\b/i;

// Every string in an entry, with where it sits: the voice of the sheet (`sheet`), a letter the
// person sends (`message`), or steps shown after their Yes (`steps`).
type Kind = "sheet" | "message" | "steps" | "header";
const stringsOf = (entry: Entry): { kind: Kind; text: string }[] => {
  const out: { kind: Kind; text: string }[] = [{ kind: "header", text: entry.title }];
  for (const blank of entry.blanks) {
    out.push({ kind: "sheet", text: blank.label });
    if (blank.ask) out.push({ kind: "sheet", text: blank.ask.question });
    for (const c of blank.ask?.choices ?? []) out.push({ kind: "sheet", text: c.label });
  }
  for (const part of entry.parts) {
    if (part.kind === "link") out.push({ kind: "sheet", text: part.label });
    else if (part.kind === "steps") {
      out.push(
        { kind: "steps", text: part.frame },
        ...part.lines.map((text) => ({ kind: "steps" as const, text })),
      );
    } else if (part.kind === "message") {
      out.push(
        { kind: "message", text: part.subject },
        ...part.lines.map((l) => ({ kind: "message" as const, text: l.text })),
      );
    } else {
      out.push({ kind: "header", text: part.title });
      if ("note" in part && part.note) out.push({ kind: "sheet", text: part.note });
    }
  }
  return out;
};

const condPaths = (cond: Cond | undefined): string[] => {
  if (!cond) return [];
  if ("eq" in cond) return [cond.eq[0]];
  if ("has" in cond) return [cond.has];
  if ("not" in cond) return condPaths(cond.not);
  return cond.all.flatMap(condPaths);
};
const contextPathsOf = (entry: Entry): string[] => [
  ...entry.blanks.flatMap((b) => condPaths(b.when)),
  ...entry.blanks.flatMap((b) => b.fill.flatMap((f) => (f.from === "context" ? [f.path] : []))),
  ...entry.parts.flatMap((part: Part) => [
    ...("when" in part ? condPaths(part.when) : []),
    ...(part.kind === "link" ? [part.from] : []),
    ...(part.kind === "steps" && part.sourceFrom ? [part.sourceFrom] : []),
    ...(part.kind === "message" ? part.lines.flatMap((l) => condPaths(l.when)) : []),
  ]),
];

const sentences = (text: string) =>
  text
    .split(/(?<=[.!?:])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

// What each real entry renders for the made-up people: a sheet per entry, one for sample data too.
const TAX = entryById("tax-papers-and-answers")!;
const PRICE = entryById("fight-price-increase")!;
const REFUND = entryById("request-refund")!;
const rendered: { entry: Entry; sheet: Sheet; sample: boolean }[] = [
  { entry: PREFILL_CATALOG[0], sheet: fill(PREFILL_CATALOG[0], priya()), sample: false },
  {
    entry: PREFILL_CATALOG[0],
    sheet: fill(PREFILL_CATALOG[0], priya({ record: readerOf({}), flags: { sample: true } })),
    sample: true,
  },
  { entry: PREFILL_CATALOG[1], sheet: fill(PREFILL_CATALOG[1], marcus()), sample: false },
  { entry: TAX, sheet: fill(TAX, lena()), sample: false },
  { entry: TAX, sheet: fill(TAX, lena({ flags: { sample: true } })), sample: true },
  { entry: PRICE, sheet: fill(PRICE, noor()), sample: false },
  {
    entry: PRICE,
    sheet: fill(PRICE, noor({ record: readerOf({}), flags: { sample: true } })),
    sample: true,
  },
  { entry: REFUND, sheet: fill(REFUND, owen()), sample: false },
  {
    entry: REFUND,
    sheet: fill(REFUND, owen({ record: readerOf({}), flags: { sample: true } })),
    sample: true,
  },
];
// The sheet's own voice and the letters, as text: no steps (a steps part may tell), no link (Jane's
// own list, not written text) and, for the answers part, only its title and note: its rows are the
// person's own answers under the tax record's own labels ("How you file taxes: single"), which the
// model-text guardrail reads as tax advice though no one is advising.
const outsideSteps = (sheet: Sheet): string =>
  sheet.parts
    .flatMap((part) => {
      if (part.kind === "steps" || part.kind === "link") return [];
      if (part.kind === "told") return [[part.title, part.note ?? ""].join("\n")];
      if (part.kind === "message") return [[part.subject, part.body].join("\n\n")];
      if (part.kind === "papers") return [[part.title, ...part.rows, part.note ?? ""].join("\n")];
      return [
        [
          part.demoLabel ?? "",
          part.title,
          ...part.rows.map((r) => `${r.label} ${r.value ?? ""}`),
        ].join("\n"),
      ];
    })
    .join("\n\n");

describe("the catalog", () => {
  it("has the five entries, with unique ids", () => {
    const ids = PREFILL_CATALOG.map((e) => e.id);
    expect(ids).toEqual([
      "cancel-subscription-email",
      "fee-refund-request",
      "fight-price-increase",
      "request-refund",
      "tax-papers-and-answers",
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(entryById("fee-refund-request")?.about).toBe("bank_account");
    expect(entryById("nope")).toBeNull();
  });

  it.each(PREFILL_CATALOG.map((e) => [e.id, e] as const))(
    "%s: every record key is in the registry",
    (_id, entry) => {
      for (const blank of entry.blanks) {
        for (const f of blank.fill)
          if (f.from === "record") expect(isRecordFactKey(f.key), f.key).toBe(true);
        if (blank.ask?.writes) {
          expect(isRecordFactKey(blank.ask.writes), blank.ask.writes).toBe(true);
          // What it writes is the kind of value it asks for, about the right subject.
          const spec = RECORD_FACTS[blank.ask.writes];
          expect(spec.type).toBe(blank.ask.type);
          expect(blank.ask.about ?? "self").toBe(spec.subject === "self" ? "self" : "subject");
        }
      }
      for (const part of entry.parts) {
        if (part.kind === "told")
          for (const key of part.keys) expect(isTaxFactKey(key), key).toBe(true);
      }
    },
  );

  it.each(PREFILL_CATALOG.map((e) => [e.id, e] as const))(
    "%s: every {blank} is declared and every path is in the registry",
    (_id, entry) => {
      const ids = new Set(entry.blanks.map((b) => b.id));
      const registry = CONTEXT_PATHS[entry.about];
      for (const { text } of stringsOf(entry)) {
        for (const [, token] of text.matchAll(/\{([A-Za-z0-9_.]+)\}/g)) {
          if (token.includes(".")) expect(registry, `{${token}}`).toHaveProperty(token);
          else expect(ids.has(token), `{${token}} in "${text}"`).toBe(true);
        }
      }
      for (const part of entry.parts) {
        if (part.kind === "message") {
          if (part.to) expect(ids.has(part.to)).toBe(true);
          for (const line of part.lines)
            for (const need of line.needs ?? []) expect(ids.has(need), need).toBe(true);
        }
        if (part.kind === "fields")
          for (const f of part.fields) expect(ids.has(f.blank), f.blank).toBe(true);
      }
      for (const path of contextPathsOf(entry)) expect(registry, path).toHaveProperty(path);
    },
  );

  it.each(PREFILL_CATALOG.map((e) => [e.id, e] as const))(
    "%s: every required blank can be filled or asked, and no neverStore blank has a source",
    (_id, entry) => {
      for (const blank of entry.blanks) {
        if (blank.required)
          expect(blank.fill.length > 0 || blank.ask !== undefined, blank.id).toBe(true);
        if (blank.neverStore) {
          expect(blank.fill, blank.id).toEqual([]);
          expect(blank.ask, blank.id).toBeUndefined();
        }
      }
    },
  );

  it.each(PREFILL_CATALOG.map((e) => [e.id, e] as const))(
    "%s: no sentence outside a steps part starts with a verb",
    (_id, entry) => {
      const bad = stringsOf(entry)
        .filter(({ kind }) => kind !== "steps")
        .flatMap(({ text }) => sentences(text.replace(/\{[^}]+\}/g, "X")))
        .filter((s) => IMPERATIVE_FIRST.test(s));
      expect(bad).toEqual([]);
    },
  );

  it.each(PREFILL_CATALOG.map((e) => [e.id, e] as const))(
    "%s: no banned word outside a steps part, no imperative cancel/file/elect and no form number in a header or the sheet's voice",
    (_id, entry) => {
      for (const { kind, text } of stringsOf(entry)) {
        if (kind === "steps") continue;
        for (const [name, pattern] of BANNED)
          expect(pattern.test(text), `"${text}" has "${name}"`).toBe(false);
        if (kind !== "message") {
          for (const [name, pattern] of IMPERATIVE_WORDS)
            expect(pattern.test(text), `"${text}" has "${name}"`).toBe(false);
        }
        if (kind === "header") expect(FORM_NUMBER.test(text), text).toBe(false);
      }
    },
  );

  it("every leadsFrom finding type has an action in ACTION_FOR_FINDING, and the old kits stay for the rest", () => {
    for (const entry of PREFILL_CATALOG) {
      for (const type of entry.leadsFrom.findingTypes ?? [])
        expect(ACTION_FOR_FINDING).toHaveProperty(type);
    }
    expect(entryForFinding("subscription_review")?.id).toBe("cancel-subscription-email");
    expect(entryForFinding("bank_fees")?.id).toBe("fee-refund-request");
    // A price rise and the three refund kinds (a trial that turned into a charge among them) have a
    // sheet; the duplicate-plan cards and the rest keep the old kit.
    expect(entryForFinding("price_increase")?.id).toBe("fight-price-increase");
    for (const type of ["duplicate_charge", "charge_after_cancel", "trial_conversion"] as const) {
      expect(entryForFinding(type)?.id, type).toBe("request-refund");
    }
    for (const type of ["duplicate_subscription", "covered_by_card", "idle_cash"] as const) {
      expect(entryForFinding(type), type).toBeNull();
    }
    expect(entryById("tax-papers-and-answers")?.leadsFrom.taxRuleIds).toEqual(["aotc", "llc"]);
  });
});

describe("what the entries render for made-up people", () => {
  it.each(
    rendered.map((r, i) => [`${r.entry.id} #${i}${r.sample ? " (sample)" : ""}`, r] as const),
  )(
    "%s: no banned word, no verb-first sentence, no instruction to act, and the guardrail passes",
    (_name, { sheet, sample }) => {
      const text = outsideSteps(sheet);
      for (const [name, pattern] of BANNED)
        expect(pattern.test(text), `"${name}" in the sheet`).toBe(false);
      expect(tellsThemToAct(text)).toBe(false);
      const allowed = [3400, 6800, 1549, 1799, 4999];
      // Sample data is checked with the demo-advice profile, as everywhere else it may show advice.
      expect(
        checkGuardrails(text, allowed, undefined, sample ? "demo_advice" : "standard"),
      ).toEqual({
        ok: true,
      });
      // A sentence of the sheet's own voice (not a letter) never starts with a verb.
      for (const part of sheet.parts) {
        if (part.kind === "papers" || part.kind === "told") {
          for (const s of sentences([part.title, part.note ?? ""].join(" ")))
            expect(IMPERATIVE_FIRST.test(s), s).toBe(false);
        }
      }
      // No placeholder is left in what a person sees.
      expect(sheet.text).not.toMatch(/\{[A-Za-z0-9_.]+\}/);
    },
  );

  it("a form number appears only inside a row of the papers list, which says 'may be asked for'", () => {
    const tax = rendered.find((r) => r.entry.id === "tax-papers-and-answers" && !r.sample)!.sheet;
    const papers = tax.parts.find((p) => p.kind === "papers")!;
    expect(papers).toMatchObject({ title: "Papers you may be asked for" });
    const elsewhere = tax.text.replace(/^- .*(?:1098-T|W-2).*$/gm, "");
    expect(FORM_NUMBER.test(elsewhere)).toBe(false);
    expect(tax.text).toContain("1098-T from Westbrook University");
  });

  it("a real account's tax sheet has no form lines and no 'filled N of M' wording", () => {
    const tax = rendered.find((r) => r.entry.id === "tax-papers-and-answers" && !r.sample)!.sheet;
    expect(tax.parts.some((p) => p.kind === "fields")).toBe(false);
    expect(tax.text).not.toMatch(/\bfilled\b|\bline \d|Form \d{4}|Demo advice/i);
  });

  it("the fee total equals the lines listed", () => {
    const sheet = rendered.find((r) => r.entry.id === "fee-refund-request")!.sheet;
    const body = (sheet.parts.find((p) => p.kind === "message") as { body: string }).body;
    const listed = [...body.matchAll(/: \$([\d,]+\.\d\d), overdraft fee/g)].map((m) =>
      Math.round(Number(m[1].replace(",", "")) * 100),
    );
    const total = /The total of these is \$([\d,]+\.\d\d)/.exec(body)!;
    expect(listed.reduce((a, b) => a + b, 0)).toBe(
      Math.round(Number(total[1].replace(",", "")) * 100),
    );
    expect(listed).toEqual([3400, 3400]);
  });
});

describe("a fourth entry needs no new code", () => {
  // A refund request for a trial that turned into a charge, written with paths that already exist.
  const refundForTrial: Entry = {
    id: "trial-refund-email",
    version: 1,
    title: "Asking for a refund of a trial charge",
    kind: "email",
    about: "merchant",
    leadsFrom: { findingTypes: ["duplicate_subscription"] },
    blanks: [
      {
        id: "merchant",
        label: "Company",
        fill: [{ from: "context", path: "merchant.name" }],
        required: true,
      },
      {
        id: "charged",
        label: "Latest charge",
        fill: [{ from: "context", path: "stream.lastCharge" }],
        format: "date",
        required: false,
      },
      {
        id: "holder",
        label: "Name on the account",
        required: true,
        fill: [
          { from: "record", key: "contact.full_name" },
          { from: "account", field: "name" },
        ],
        ask: { question: "What name is the {merchant} account under?", type: "name" },
      },
    ],
    parts: [
      {
        kind: "message",
        subject: "Question about a {merchant} charge",
        lines: [
          { text: "Hello," },
          {
            text: "I was charged by {merchant} on {charged}. Could you please tell me whether this charge can be refunded?",
            needs: ["charged"],
          },
          { text: "Thank you," },
          { text: "{holder}", tight: true },
        ],
      },
    ],
    check: null,
  };

  it("renders through the same filler, and passes the same rules", () => {
    expect(
      entryForFinding("duplicate_subscription", [...PREFILL_CATALOG, refundForTrial])?.id,
    ).toBe("trial-refund-email");
    const registry = CONTEXT_PATHS.merchant;
    for (const path of contextPathsOf(refundForTrial)) expect(registry).toHaveProperty(path);
    const sheet = fill(refundForTrial, priya());
    expect(sheet.text).toContain("I was charged by Streamflix on Nov 3, 2026.");
    expect(sheet.text).toContain("Priya Raman");
    expect(sheet.counts).toEqual({ filled: 3, total: 3, told: 1, bank: 2 });
    for (const [name, pattern] of BANNED) expect(pattern.test(sheet.text), name).toBe(false);
    expect(tellsThemToAct(sheet.text)).toBe(false);
    expect(checkGuardrails(sheet.text, [])).toEqual({ ok: true });
  });
});

describe("the context registry", () => {
  it("names a type and an origin for every path, and no path is shared by two kinds of subject", () => {
    const seen = new Set<string>();
    for (const [about, paths] of Object.entries(CONTEXT_PATHS)) {
      for (const [path, spec] of Object.entries(paths)) {
        expect(spec.type && spec.origin, `${about}/${path}`).toBeTruthy();
        expect(seen.has(path), path).toBe(false);
        seen.add(path);
      }
    }
  });

  it("the bank fixture provides only registered paths", () => {
    for (const path of Object.keys(harborContext()))
      expect(CONTEXT_PATHS.bank_account).toHaveProperty(path);
  });
});

import { DEMO_ADVICE_LABEL } from "@/config/advice";
import { RECORD_FACTS } from "@/config/record-facts";
import { PREFILL_FLAGS } from "@/config/prefill-flags";
import { taxFactSpec } from "@/config/tax-facts";
import { pathSpec, type PathOrigin } from "@/lib/prefill/paths";
import {
  contextText,
  holds,
  interpolate,
  interpolateLines,
  renderMessage,
  safeUrl,
  type Resolve,
} from "@/lib/prefill/render";
import type {
  Blank,
  Entry,
  FillInput,
  Missing,
  RenderedPart,
  Sheet,
  SheetBlank,
  Source,
  ToldRow,
} from "@/lib/prefill/types";
import { checkRecordValue } from "@/lib/record/validate";

// The filler (design note, section E): an entry and what Jane knows about the subject become a
// sheet. PURE: no database, no clock, no network; the same input gives the same sheet. It says
// where every value came from and counts only the ones that are the person's word or their bank's.

// How far a source is trusted when one blank could be filled several ways: the person's own word and
// their bank's data first, then Jane's own list, then a copy of their account, then a guess. The
// first in the entry's own order wins among equals.
const RANK: Record<Source, number> = { told: 0, bank: 0, reference: 1, account: 2, guess: 3 };
const COUNTED: readonly Source[] = ["told", "bank"];

type Candidate = {
  value: string;
  source: Source;
  asOf: string | null;
  rank: number;
  order: number;
};

const originSource = (origin: PathOrigin, given: "told" | "bank" | undefined): Source => {
  if (origin === "bank") return "bank";
  if (origin === "reference") return "reference";
  if (origin === "guess") return "guess";
  // An answer: the loader says whether the person told it or the bank showed it. Unsaid, it is not
  // trusted enough to count.
  return given ?? "guess";
};

// A value for a blank that asks for a name or an email must be one the store would keep: the same
// validators run on a value taken from anywhere, so a pasted address or a number never reaches a
// message. Other blanks take their text as it is.
function acceptable(blank: Blank, value: string): boolean {
  const type = blank.ask?.type;
  if (type === "name" || type === "email") return checkRecordValue(type, value).ok;
  return true;
}

function candidates(entry: Entry, blank: Blank, input: FillInput): Candidate[] {
  if (blank.neverStore) return [];
  const found: Candidate[] = [];
  blank.fill.forEach((from, order) => {
    const add = (value: string | null, source: Source, asOf: string | null) => {
      if (value === null || value.trim() === "" || !acceptable(blank, value)) return;
      found.push({ value, source, asOf, rank: RANK[source], order });
    };
    if (from.from === "record") {
      const about = from.about ?? (RECORD_FACTS[from.key].subject === "self" ? "self" : "subject");
      const hit = input.record(from.key, about);
      if (hit) add(hit.value, hit.source, hit.asOf);
    } else if (from.from === "context") {
      const spec = pathSpec(entry.about, from.path);
      const held = input.context[from.path];
      if (spec && held) {
        const type = blank.format === "money" ? "money" : spec.type;
        add(contextText(type, held), originSource(spec.origin, held.source), held.asOf ?? null);
      }
    } else {
      add(input.account[from.field], "account", null);
    }
  });
  return found;
}

function resolveBlank(entry: Entry, blank: Blank, input: FillInput): SheetBlank {
  // A blank that does not apply here has no value, no question and no place in the count.
  if (!holds(blank.when, input.context)) {
    return {
      id: blank.id,
      label: blank.label,
      value: null,
      source: null,
      asOf: null,
      editable: false,
    };
  }
  const best = candidates(entry, blank, input).sort(
    (a, b) => a.rank - b.rank || a.order - b.order,
  )[0];
  return {
    id: blank.id,
    label: blank.label,
    value: best?.value ?? null,
    source: best?.source ?? null,
    asOf: best?.asOf ?? null,
    editable: blank.ask !== undefined,
  };
}

function resolver(entry: Entry, input: FillInput, blanks: SheetBlank[]): Resolve {
  return {
    about: entry.about,
    context: input.context,
    blank: (id) => blanks.find((b) => b.id === id)?.value ?? null,
  };
}

const planText = (parts: RenderedPart[]): string =>
  parts
    .map((part) => {
      switch (part.kind) {
        case "link":
          return `${part.label}: ${part.url}`;
        case "steps":
          return [
            part.frame,
            ...part.lines.map((line, i) => `${i + 1}. ${line}`),
            ...(part.source ? [part.source] : []),
          ].join("\n");
        case "message":
          return `${part.to ? `To: ${part.to}\n` : ""}Subject: ${part.subject}\n\n${part.body}`;
        case "papers":
          return [
            part.title,
            ...part.rows.map((r) => `- ${r}`),
            ...(part.note ? [part.note] : []),
          ].join("\n");
        case "told":
          return [
            part.title,
            ...part.rows.map((r) => `- ${r.label}: ${r.value ?? "not told yet"}`),
            ...(part.note ? [part.note] : []),
          ].join("\n");
        case "fields":
          return [
            ...(part.demoLabel ? [part.demoLabel] : []),
            part.title,
            ...part.rows.map(
              (r) => `- ${r.label}${r.line ? ` (${r.line})` : ""}: ${r.value ?? ""}`,
            ),
          ].join("\n");
      }
    })
    .join("\n\n");

export function fill(entry: Entry, input: FillInput): Sheet {
  const blanks = entry.blanks.map((blank) => resolveBlank(entry, blank, input));
  const resolve = resolver(entry, input, blanks);

  // The questions for what is still empty and can be asked: with the company's or bank's name in
  // them where the entry says so.
  const missing: Missing[] = entry.blanks.flatMap((blank, i): Missing[] => {
    if (blanks[i].value !== null || !blank.ask || !holds(blank.when, input.context)) return [];
    const question = blank.ask.question.replace(/\{([A-Za-z0-9_]+)\}/g, (_all, id: string) => {
      const other = entry.blanks.find((b) => b.id === id);
      return resolve.blank(id) ?? other?.label.toLowerCase() ?? "it";
    });
    return [
      {
        blankId: blank.id,
        question,
        type: blank.ask.type,
        ...(blank.ask.choices ? { choices: blank.ask.choices } : {}),
      },
    ];
  });

  const parts: RenderedPart[] = [];
  for (const part of entry.parts) {
    if (part.kind === "link") {
      if (!holds(part.when, input.context)) continue;
      const spec = pathSpec(entry.about, part.from);
      const url = safeUrl(spec ? contextText(spec.type, input.context[part.from]) : null);
      const label = interpolate(part.label, resolve);
      if (url && label) parts.push({ kind: "link", label, url });
    } else if (part.kind === "steps") {
      if (!holds(part.when, input.context)) continue;
      const frame = interpolate(part.frame, resolve);
      const lines = part.lines.flatMap((line) => interpolateLines(line, resolve));
      // A part with no lines at all is a statement on its own (the frame); one whose lines all came out
      // empty shows nothing.
      if (!frame || (part.lines.length > 0 && lines.length === 0)) continue;
      const source = part.sourceFrom ? contextText("text", input.context[part.sourceFrom]) : null;
      parts.push({ kind: "steps", frame, source: source ? `Source: ${source}` : null, lines });
    } else if (part.kind === "message") {
      if (!holds(part.when, input.context)) continue;
      const subject = interpolate(part.subject, resolve);
      const body = renderMessage(part.lines, resolve);
      if (!subject || body === "") continue;
      parts.push({
        kind: "message",
        to: part.to ? (resolve.blank(part.to) ?? null) : null,
        subject,
        body,
      });
    } else if (part.kind === "papers") {
      const spec = pathSpec(entry.about, "papers.rows");
      const text = spec ? contextText(spec.type, input.context["papers.rows"]) : null;
      parts.push({
        kind: "papers",
        title: part.title,
        note: part.note ?? null,
        rows: text ? text.split("\n") : [],
      });
    } else if (part.kind === "told") {
      const rows: ToldRow[] = part.keys.map((key) => {
        const held = input.context[`told.${key}`];
        const spec = pathSpec(entry.about, `told.${key}`);
        const value = spec ? contextText(spec.type, held) : null;
        return {
          key,
          label: taxFactSpec(key).label,
          value,
          source: value !== null && spec ? originSource(spec.origin, held?.source) : null,
          asOf: value !== null ? (held?.asOf ?? null) : null,
        };
      });
      parts.push({ kind: "told", title: part.title, note: part.note ?? null, rows });
    } else {
      // The form-mapping part: off for real accounts until the lawyer has read it, on for sample data
      // (under the demo-advice label).
      const on = PREFILL_FLAGS[part.flag][input.flags.sample ? "sample" : "realAccounts"];
      if (!on) continue;
      parts.push({
        kind: "fields",
        title: part.title,
        demoLabel: input.flags.sample ? DEMO_ADVICE_LABEL : null,
        rows: part.fields.flatMap((field) => {
          const blank = entry.blanks.find((b) => b.id === field.blank);
          const held = blanks.find((b) => b.id === field.blank);
          return blank && held
            ? [
                {
                  label: blank.label,
                  line: field.line,
                  value: held.value,
                  neverStore: blank.neverStore === true,
                },
              ]
            : [];
        }),
      });
    }
  }

  const counted = blanks.filter(
    (b, i) => !entry.blanks[i].neverStore && b.source !== null && COUNTED.includes(b.source),
  );
  return {
    entryId: entry.id,
    ref: input.ref,
    counts: {
      filled: counted.length,
      total: entry.blanks.filter((b) => !b.neverStore && holds(b.when, input.context)).length,
      told: counted.filter((b) => b.source === "told").length,
      bank: counted.filter((b) => b.source === "bank").length,
    },
    accountUsed: blanks.filter((b) => b.source === "account").map((b) => b.id),
    blanks,
    missing,
    parts,
    text: planText(parts),
  };
}

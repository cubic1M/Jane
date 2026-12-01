import { dayLabel } from "@/lib/day-label";
import { formatCents } from "@/lib/money";
import { pathSpec, type PathType } from "@/lib/prefill/paths";
import type {
  Cond,
  Context,
  ContextEntry,
  Entry,
  FeeLine,
  Line,
  PaperRow,
} from "@/lib/prefill/types";

// The pure pieces of the filler: how a value reads, conditions, and the message renderer (design
// note, sections D and E). No database, no clock.

type About = Entry["about"];

export const feeLineText = (line: FeeLine): string =>
  `${dayLabel(line.date, { year: true })}: ${formatCents(line.cents)}, ${line.label}`;

export const paperText = (row: PaperRow): string =>
  `${row.form}${row.payer ? ` from ${row.payer}` : ""}${row.usual ? `, usually sent by ${row.usual}` : ""}`;

// How a context value reads as text: money as dollars, a day as "Nov 3, 2026", a list one item a
// line. Empty becomes null, so "nothing known" and "" are the same thing.
export function contextText(type: PathType, entry: ContextEntry | undefined): string | null {
  if (!entry) return null;
  const value = entry.value;
  const text = (() => {
    if (Array.isArray(value)) {
      if (type === "lines") return (value as FeeLine[]).map(feeLineText).join("\n");
      if (type === "papers") return (value as PaperRow[]).map(paperText).join("\n");
      return (value as string[]).join("\n");
    }
    if (typeof value === "boolean") return value ? "yes" : "no";
    if (typeof value === "number") return type === "money" ? formatCents(value) : String(value);
    if (type === "date") return dayLabel(value, { year: true });
    return value;
  })();
  return text.trim() === "" ? null : text;
}

// A sheet link opens only a plain web address.
export const safeUrl = (value: string | null): string | null =>
  value !== null && /^https:\/\/[^\s<>"]+$/i.test(value.trim()) ? value.trim() : null;

const present = (entry: ContextEntry | undefined): boolean => {
  if (!entry) return false;
  const value = entry.value;
  // A list of text counts only with a real item in it; rows (fees, papers) by their number.
  if (Array.isArray(value)) {
    return value.some((item) => typeof item !== "string" || item.trim() !== "");
  }
  if (typeof value === "string") return value.trim() !== "";
  return value !== false;
};

// A condition over the context's paths. Closed: equal, present, not, all.
export function holds(cond: Cond | undefined, context: Context): boolean {
  if (!cond) return true;
  if ("eq" in cond) return context[cond.eq[0]]?.value === cond.eq[1];
  if ("has" in cond) return present(context[cond.has]);
  if ("not" in cond) return !holds(cond.not, context);
  return cond.all.every((c) => holds(c, context));
}

const TOKEN = /\{([A-Za-z0-9_.]+)\}/g;

export type Resolve = {
  about: About;
  context: Context;
  // The text of a blank by id, or null when it is empty or not a blank.
  blank: (id: string) => string | null;
};

// The text a placeholder stands for: a path with a dot is a context path, anything else a blank.
function tokenText(token: string, resolve: Resolve): string | null {
  if (token.includes(".")) {
    const spec = pathSpec(resolve.about, token);
    return spec ? contextText(spec.type, resolve.context[token]) : null;
  }
  return resolve.blank(token);
}

// Fills a template. Null when any placeholder in it is empty, so a sentence never reads with a gap.
export function interpolate(template: string, resolve: Resolve): string | null {
  let missing = false;
  const text = template.replace(TOKEN, (_all, token: string) => {
    const value = tokenText(token, resolve);
    if (value === null) missing = true;
    return value ?? "";
  });
  return missing ? null : text;
}

// A step that is nothing but one list placeholder becomes one line per item.
export function interpolateLines(template: string, resolve: Resolve): string[] {
  const only = /^\{([A-Za-z0-9_.]+\.[A-Za-z0-9_.]+)\}$/.exec(template);
  if (only) {
    const spec = pathSpec(resolve.about, only[1]);
    if (spec?.type === "list") {
      const value = resolve.context[only[1]]?.value;
      return Array.isArray(value) ? (value as string[]).filter((s) => s.trim() !== "") : [];
    }
  }
  const one = interpolate(template, resolve);
  return one === null ? [] : [one];
}

const usedBlanks = (text: string): string[] =>
  [...text.matchAll(TOKEN)].map((m) => m[1]).filter((t) => !t.includes("."));

// A message's body: each line in order, dropped when its `when` is false, when a blank it uses or
// lists in `needs` is empty, or when a placeholder is empty. A blank line between lines, except
// before a line marked tight.
export function renderMessage(lines: Line[], resolve: Resolve): string {
  let body = "";
  for (const line of lines) {
    if (!holds(line.when, resolve.context)) continue;
    const needed = [...(line.needs ?? []), ...usedBlanks(line.text)];
    if (needed.some((id) => resolve.blank(id) === null)) continue;
    const text = interpolate(line.text, resolve);
    if (text === null) continue;
    body += body === "" ? text : `${line.tight ? "\n" : "\n\n"}${text}`;
  }
  return body;
}

// What the adapter expects of a response, field by field, and what Alpaca really sent: the names of
// fields missing or in another shape, never their values. Restored from b4adeb942 (Lean cut 8,
// #2473) by the founders' decision of 2026-12-18, with an object that may be missing (`optional`)
// and a list of objects (`listOf`), and `cleaned`, which keeps only what a Spec names: how the
// contract run's record option writes a fixture.

// A nested object that may be missing or null.
class Optional {
  constructor(readonly spec: Spec) {}
}
// A list whose every item is an object of this shape.
class ListOf {
  constructor(readonly spec: Spec) {}
}

// "string", "number", "boolean"; a trailing "?" also allows null or missing.
export type Spec = { [field: string]: string | Spec | Optional | ListOf };

export const optional = (spec: Spec) => new Optional(spec);
export const listOf = (spec: Spec) => new ListOf(spec);

const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const got = (v: unknown) => (v === undefined ? "nothing" : kind(v));

export function shapeMismatches(value: unknown, spec: Spec, path = ""): string[] {
  const out: string[] = [];
  const obj = (value ?? {}) as Record<string, unknown>;
  for (const [field, want] of Object.entries(spec)) {
    const at = path ? `${path}.${field}` : field;
    const v = obj[field];
    if (want instanceof ListOf) {
      if (kind(v) !== "array") {
        out.push(`${at}: expected array, got ${got(v)}`);
        continue;
      }
      // One line per field, however many items have it wrong.
      const each = (v as unknown[]).flatMap((item) => shapeMismatches(item, want.spec, `${at}[]`));
      out.push(...new Set(each));
      continue;
    }
    if (want instanceof Optional) {
      if (v === undefined || v === null) continue;
      if (kind(v) !== "object") out.push(`${at}: expected object, got ${got(v)}`);
      else out.push(...shapeMismatches(v, want.spec, at));
      continue;
    }
    if (typeof want === "object") {
      if (kind(v) !== "object") out.push(`${at}: expected object, got ${got(v)}`);
      else out.push(...shapeMismatches(v, want, at));
      continue;
    }
    const isOptional = want.endsWith("?");
    const type = isOptional ? want.slice(0, -1) : want;
    if (v === undefined || v === null) {
      if (!isOptional) out.push(`${at}: missing`);
    } else if (kind(v) !== type) {
      out.push(`${at}: expected ${type}, got ${kind(v)}`);
    }
  }
  return out;
}

// Only the fields a Spec names, and of a plain field only a string, number, boolean or null: what a
// recorded fixture keeps of Alpaca's answer. Everything else Alpaca sent is left out.
export function cleaned(value: unknown, spec: Spec): Record<string, unknown> {
  const obj = (value ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [field, want] of Object.entries(spec)) {
    const v = obj[field];
    if (v === undefined) continue;
    if (want instanceof ListOf) {
      if (Array.isArray(v)) out[field] = v.map((item) => cleaned(item, want.spec));
      else if (v === null) out[field] = null;
    } else if (want instanceof Optional || typeof want === "object") {
      const inner = want instanceof Optional ? want.spec : want;
      if (v === null) out[field] = null;
      else if (kind(v) === "object") out[field] = cleaned(v, inner);
    } else if (v === null || ["string", "number", "boolean"].includes(typeof v)) {
      out[field] = v;
    }
  }
  return out;
}

export type ContractResult = {
  connector: string;
  // null: not tried (keys missing).
  reachable: boolean | null;
  parsed: boolean | null;
  // Test things the run made at the partner, by kind (never their ids).
  created: string[];
  mismatches: string[];
  // What each call found, by name and yes or no only ("tiers exist: no").
  checks: string[];
  note: string;
};

const yn = (v: boolean | null) => (v === null ? "not tried" : v ? "yes" : "no");

// One line per partner and one per check: yes or no, names of fields, nothing a partner sent.
export const formatContract = (r: ContractResult) =>
  `${r.connector}: reachable ${yn(r.reachable)}, parsed ${yn(r.parsed)}` +
  (r.created.length ? `, made test ${r.created.join(", ")}` : "") +
  (r.mismatches.length ? `, mismatches: ${r.mismatches.join("; ")}` : ", no mismatches") +
  (r.note ? `. ${r.note}` : "") +
  r.checks.map((check) => `\n  ${check}`).join("");

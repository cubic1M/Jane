import { RECORD_LIMITS, type RecordValueType } from "@/config/record-facts";

// What may be stored in the record, by the kind of value (prefill system). Type by type, with no
// general "looks like a secret" pattern: a name is letters, an email is one plain address, a choice
// is one of a list the caller owns, and any value with 8 or more digits is refused whatever its
// type. A refusal says which rule, never echoes the value.

export type RecordValueProblem = "digits" | "name" | "email" | "choice";

export type Checked = { ok: true; value: string } | { ok: false; problem: RecordValueProblem };

// What is counted: the text as a keyboard or a paste could have written it, so a digit cannot hide.
// NFKC turns fullwidth and similar forms into plain ones; zero-width and direction-control
// characters are removed; the separators people put in numbers (spaces, dashes, dots, slashes,
// underscores, brackets) are dropped; every digit of any script counts.
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/gu;
const SEPARATORS = /[\s\-./_()[\]]/gu;

export function digitCount(text: string): number {
  const plain = text.normalize("NFKC").replace(INVISIBLE, "").replace(SEPARATORS, "");
  return (plain.match(/\p{Nd}/gu) ?? []).length;
}

// A card number with spaces, a routing or account number, an SSN written 123 45 6789 and an IBAN all
// have 8 or more.
export const hasTooManyDigits = (text: string): boolean =>
  digitCount(text) >= RECORD_LIMITS.digitsRefusedFrom;

// Letters (any script), marks, and the three marks a name uses: . ' - (and the curly apostrophe).
const NAME_CHARS = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;

function checkName(raw: string): Checked {
  const value = raw.trim().replace(/\s+/g, " ");
  const { nameMinChars, nameMaxChars, nameMaxWords } = RECORD_LIMITS;
  if (value.length < nameMinChars || value.length > nameMaxChars) return fail("name");
  if (!NAME_CHARS.test(value)) return fail("name");
  if (value.split(" ").length > nameMaxWords) return fail("name");
  return { ok: true, value };
}

// One plain address: no spaces, one @, a dotted domain, and none of the characters that let a
// pasted link or a second address ride along (? & % , ;). Lower case, since addresses are read that
// way.
const EMAIL =
  /^[A-Za-z0-9._+'-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function checkEmail(raw: string): Checked {
  const value = raw.trim();
  if (value.length === 0 || value.length > RECORD_LIMITS.emailMaxChars) return fail("email");
  if (/\s/.test(value) || /[?&%,;]/.test(value)) return fail("email");
  if (value.split("@").length !== 2 || !EMAIL.test(value)) return fail("email");
  return { ok: true, value: value.toLowerCase() };
}

function fail(problem: RecordValueProblem): Checked {
  return { ok: false, problem };
}

// `choices`: the values the blank itself offers; a choice outside them is refused. It must be a
// constant the server owns (the catalog's own list), never built from a request: a list taken from
// the request would let anything through.
export function checkRecordValue(
  type: RecordValueType,
  raw: unknown,
  { choices = [] }: { choices?: readonly string[] } = {},
): Checked {
  if (typeof raw !== "string") return fail(type);
  if (hasTooManyDigits(raw)) return fail("digits");
  if (type === "name") return checkName(raw);
  if (type === "email") return checkEmail(raw);
  return choices.includes(raw) ? { ok: true, value: raw } : fail("choice");
}

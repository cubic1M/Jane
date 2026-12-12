import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Jane's side of the table never reaches a vendor's rule sheet, directly or through anything it
// imports: the deciding and the writing (jane/, and the engine files that read a reply, send, step and
// record a choice) learn what a desk will do only from what the desk says. A desk sheet is any file
// under world/desks/. Reads every import, require and dynamic import, and follows them.

const ROOT = resolve(__dirname, "../../../..");
const PRACTICE = join(ROOT, "src/lib/practice");
const SHEETS = join(PRACTICE, "world/desks");

const JANE_SIDE = [
  "jane/decide.ts",
  "jane/messages.ts",
  "jane/offer.ts",
  "jane/read-reply.ts",
  "engine/reply.ts",
  "engine/send.ts",
  "engine/step.ts",
  "engine/choices.ts",
  "engine/facts.ts",
  "engine/words.ts",
  "limits.ts",
  "timing.ts",
  "bill-math.ts",
  "ids.ts",
].map((f) => join(PRACTICE, f));

const SPECS =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+|@\/lib\/practice\/[^"']+|@\/config\/[^"']+)["']/g;

function resolveSpec(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(ROOT, "src", spec.slice(2))
    : resolve(dirname(from), spec);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function reach(start: string): Map<string, string[]> {
  const seen = new Map<string, string[]>([[start, [start]]]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.shift()!;
    const text = readFileSync(file, "utf8");
    for (const [, spec] of text.matchAll(SPECS)) {
      const next = resolveSpec(file, spec!);
      if (next && !seen.has(next)) {
        seen.set(next, [...seen.get(file)!, next]);
        queue.push(next);
      }
    }
  }
  return seen;
}

describe("Jane's side of a practice case", () => {
  it("lists files that exist", () => {
    for (const file of JANE_SIDE) expect(existsSync(file), file).toBe(true);
  });

  it("reaches no desk's rule sheet, however far it follows its imports", () => {
    for (const file of JANE_SIDE) {
      for (const [reached, path] of reach(file)) {
        expect(
          reached.startsWith(`${SHEETS}/`),
          `${file} reaches ${reached} through ${path.map((p) => p.replace(ROOT, "")).join(" -> ")}`,
        ).toBe(false);
      }
    }
  });

  it("holds no desk's own rule, such as its cap, in what it can reach", () => {
    for (const file of JANE_SIDE) {
      for (const reached of reach(file).keys()) {
        if (reached.startsWith(`${SHEETS}/`)) continue;
        expect(readFileSync(reached, "utf8"), reached).not.toMatch(
          /DESK_MAX_OFF|appliesDiscount|bestSavingCents/,
        );
      }
    }
  });

  it("is checked: a file that does import a sheet is caught", () => {
    const sheetImporter = join(PRACTICE, "world/desks/index.ts");
    expect([...reach(sheetImporter).keys()].some((f) => f.startsWith(`${SHEETS}/`))).toBe(true);
  });
});

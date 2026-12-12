import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Jane's side never imports a desk's rule sheet: it learns what a desk does only from what the desk
// says. Reads the imports of every file under src/lib/practice/jane/.

const here = __dirname;
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith(".ts") ? [path] : [];
  });
const importsOf = (path: string) =>
  [...readFileSync(path, "utf8").matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);

describe("Jane's side of a practice case", () => {
  const sources = files(here).filter((f) => !f.endsWith(".test.ts"));

  it("has files to check", () => expect(sources.length).toBeGreaterThanOrEqual(4));

  it("imports nothing of the vendor's world", () => {
    for (const file of sources) {
      for (const spec of importsOf(file)) {
        expect(spec, `${file} imports ${spec}`).not.toMatch(
          /world|desks?\b|dry-run|rule-fixtures|referee/,
        );
      }
    }
  });

  it("holds no desk's name or its rules", () => {
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(
        /Harbor Cable|Summit Telecom|Lakeline|Cornerstone|Pioneer Fiber|Northgate/,
      );
      expect(text, file).not.toMatch(/DESK_MAX_OFF|appliesDiscount|bestSavingCents/);
    }
  });
});

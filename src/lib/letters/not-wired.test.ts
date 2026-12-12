import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// checkLetter is for later steps: real business cases do not exist yet, so nothing may call it. This
// fails the day something does, and that change deletes this test on purpose, in a PR a person reads.

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "generated") return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("checkLetter is not wired into anything", () => {
  it("is named only in its own file and in tests", () => {
    const users = walk("src").filter(
      (file) =>
        !/\.test\.tsx?$/.test(file) &&
        readFileSync(file, "utf8")
          .split("\n")
          .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && line.includes("checkLetter")),
    );
    expect(users).toEqual(["src/lib/letters/check.ts"]);
  });
});

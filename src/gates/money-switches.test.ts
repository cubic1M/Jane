import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REAL_ACCOUNT_ADVICE } from "@/config/advice";
import { CONCIERGE_ACTIONS } from "@/config/concierge";
import * as moneyMovement from "@/config/money-movement";
import {
  HUMAN_REVIEW_READY,
  REAL_ACCOUNT_AGENT_OPT_IN,
  REAL_CONNECTORS,
  REAL_MONEY_MOVEMENT,
  REAL_TRADING,
} from "@/config/real-money";
import { isProtectedPath } from "../../.github/scripts/gates/core.mjs";
import {
  LIST_FILE,
  LOCKED_FILES,
  LOOK_ALIKES,
  MONEY_SWITCHES,
  envReadsIn,
  isCodeFile,
  isTestCode,
  namesIn,
  readSwitch,
  splitCode,
  unlistedIn,
} from "../../.github/scripts/gates/money-switches.mjs";

// The pin test (spec step 308): every real-money switch is off, read two ways (imported, and from
// its file by the list's own reader), and src/ holds no switch the list doesn't know. A protected
// file: CI flags a change to it for a founder to read.

// Each switch, imported from its file. A switch the list adds fails here until it's imported too.
const MODULES: Record<string, Record<string, unknown>> = {
  "src/config/real-money.ts": {
    REAL_MONEY_MOVEMENT,
    REAL_TRADING,
    REAL_CONNECTORS,
    HUMAN_REVIEW_READY,
    REAL_ACCOUNT_AGENT_OPT_IN,
  },
  "src/config/advice.ts": { REAL_ACCOUNT_ADVICE },
  "src/config/concierge.ts": { CONCIERGE_ACTIONS },
};

function imported(name: string, file: string): unknown {
  const [owner, key] = name.split(".");
  const value = MODULES[file]?.[owner];
  return key === undefined ? value : (value as Record<string, unknown> | undefined)?.[key];
}

const switches = MONEY_SWITCHES.map((sw) => [sw.name, sw] as const);

describe("every real-money switch is off", () => {
  it.each(switches)("%s, imported", (_name, sw) => {
    const [owner] = sw.name.split(".");
    expect(Object.keys(MODULES[sw.file] ?? {}), `import ${owner} in this test`).toContain(owner);
    if (sw.off === "[]") expect(imported(sw.name, sw.file)).toEqual([]);
    else expect(imported(sw.name, sw.file)).toBe(false);
  });

  it.each(switches)("%s, read from its file", (_name, sw) => {
    expect(readSwitch(readFileSync(sw.file, "utf8"), sw)).toEqual({ state: "off", value: sw.off });
  });

  it("REAL_MONEY_MOVEMENT reaches its callers through src/config/money-movement.ts, off", () => {
    expect(moneyMovement.REAL_MONEY_MOVEMENT).toBe(false);
    expect(moneyMovement.REAL_MONEY_MOVEMENT).toBe(REAL_MONEY_MOVEMENT);
  });
});

// Code under src/, tests aside: a test may mock a switch on. src/generated is Prisma's output.
const files = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((file) => join("src", file))
  .filter((file) => isCodeFile(file) && !isTestCode(file) && !file.startsWith("src/generated/"));

describe("src/ holds no switch the list doesn't know", () => {
  it("reads all of src/'s code", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files).toEqual(expect.arrayContaining(["src/config/real-money.ts", "src/lib/db.ts"]));
  });

  it("has no REAL_ name, realAccounts key or switch declaration that neither list allows", () => {
    const found = files.flatMap((file) =>
      unlistedIn(file, readFileSync(file, "utf8")).map(
        (u) => `${file}:${u.line}: ${u.name} ${u.what}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it("reads no REAL_ env var: a switch is a code constant, never an env var", () => {
    const found = files.flatMap((file) =>
      envReadsIn(readFileSync(file, "utf8")).map((r) => `${file}:${r.line}: ${r.name}`),
    );
    expect(found).toEqual([]);
  });
});

describe("the list", () => {
  it.each(LOOK_ALIKES.map((l) => [l.name, l] as const))(
    "finds the look-alike %s where it says, with why",
    (_name, lookAlike) => {
      expect(namesIn(readFileSync(lookAlike.file, "utf8"))).toContain(lookAlike.name);
      expect(lookAlike.why).toMatch(/\w{4,}/);
    },
  );

  it("locks each switch's file and itself, and CI protects those and this test", () => {
    expect(LOCKED_FILES).toEqual([
      "src/config/real-money.ts",
      "src/config/advice.ts",
      "src/config/concierge.ts",
      LIST_FILE,
    ]);
    for (const file of [...LOCKED_FILES, "src/gates/money-switches.test.ts"]) {
      expect(isProtectedPath(file), file).toBe(true);
    }
    expect(isProtectedPath("src/config/money-movement.ts")).toBe(false);
  });

  it("names a real-money switch REAL_, but for HUMAN_REVIEW_READY's old name", () => {
    const names = MONEY_SWITCHES.map((sw) => sw.name.split(".").at(-1));
    expect(names.filter((name) => !/^(REAL_|realAccounts$)/.test(name ?? ""))).toEqual([
      "HUMAN_REVIEW_READY",
    ]);
  });

  it("imports nothing, so the hook can always load it", () => {
    // Read with strings blanked: its env scan names import.meta.env in a pattern.
    const { bare } = splitCode(readFileSync(LIST_FILE, "utf8"));
    expect(bare).not.toMatch(/\bimport\b|\brequire\s*\(/);
    expect(splitCode('import { x } from "y";\nconst z = require("w");').bare).toMatch(/\bimport\b/);
  });
});

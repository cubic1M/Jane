import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitCode } from "../../../.github/scripts/gates/money-switches.mjs";

// Who may call what in the permission core (spec step 309): an AI's grant reaches planAction only.
// The yes is the person's own signed-in action, the run is the jobs queue's, and the lock is opened
// by the pipeline alone. Read from the source, tests aside, so a new caller (step 307's MCP server
// included) has to be named here. Step 307 extends this for its server's files.

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

// Code, not comments: a comment that names a function isn't a call.
const SOURCE = files("src")
  .filter((path) => /\.(tsx?|mjs)$/.test(path) && !/\.test\.tsx?$/.test(path))
  .filter((path) => !path.startsWith("src/generated/") && !path.includes("/__fixtures__/"))
  .map((path) => ({ path, code: splitCode(readFileSync(path, "utf8")).code }));

// The modules a file's code reaches, as the files they are (no extension): `import … from`,
// `export … from`, `import("…")` and `require("…")`, by alias ("@/lib/x") or by any relative path
// ("./x", "../connectors/x", "./connectors/x") from wherever the file sits.
function reached(from: string, code: string): string[] {
  const specifiers = [
    ...code.matchAll(/\bfrom\s*["']([^"'\n]+)["']/g),
    ...code.matchAll(/\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]/g),
    // A bare `import "./x";`, for its effects.
    ...code.matchAll(/^[ \t]*import[ \t]*["']([^"'\n]+)["']/gm),
  ].map((match) => match[1]!.replace(/\.(?:[cm]?[jt]sx?)$/, ""));
  return specifiers.map((target) =>
    target.startsWith("@/")
      ? join("src", target.slice(2))
      : target.startsWith(".")
        ? join(dirname(from), target)
        : target,
  );
}

const moduleOf = (file: string) => file.replace(/\.ts$/, "");

// Every file but the one that defines it that names it and reaches its module, so a namesake
// elsewhere (the accountant's answerAction, the tax pages' planAction) doesn't count.
function usersOf(name: string, definedIn: string, source = SOURCE) {
  return source
    .filter(
      ({ path, code }) =>
        path !== definedIn &&
        new RegExp(`\\b${name}\\b`).test(code) &&
        reached(path, code).includes(moduleOf(definedIn)),
    )
    .map(({ path }) => path);
}

// A file that hands a module on whole, so its callers would reach it under another path: a
// re-export, or the module taken as one object.
function handsOn(definedIn: string, source = SOURCE) {
  return source
    .filter(({ path, code }) => {
      if (path === definedIn) return false;
      const whole = [
        ...code.matchAll(
          /^export\s+(?:type\s+)?(?:\*|\{[^}]*\})(?:\s+as\s+\w+)?\s+from\s*["']([^"'\n]+)["']/gm,
        ),
        ...code.matchAll(/^import\s+\*\s+as\s+\w+\s+from\s*["']([^"'\n]+)["']/gm),
        ...code.matchAll(/\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]/g),
      ].map((match) => `from "${match[1]!}"`);
      return whole.some((one) => reached(path, one).includes(moduleOf(definedIn)));
    })
    .map(({ path }) => path);
}

const PIPELINE = "src/lib/connectors/pipeline.ts";
const CONSENT = "src/lib/connectors/consent.ts";
const SETTINGS = "src/app/settings/connections/actions.ts";

describe("who calls the permission core", () => {
  it("reads the app's code", () => {
    expect(SOURCE.length).toBeGreaterThan(1000);
    expect(SOURCE.map((s) => s.path)).toContain(PIPELINE);
  });

  // Before, only "@/lib/connectors/pipeline" and "./pipeline" were seen, so a caller one folder up
  // or down passed unlisted.
  it("sees a caller however it imports the module", () => {
    const calls = (path: string, text: string) =>
      usersOf("answerAction", PIPELINE, [{ path, code: splitCode(text).code }]);
    const use = "await answerAction(userId, id, { yes: true, amountCents, fingerprint });";
    for (const [path, specifier] of [
      ["src/lib/jane-agent/tools.ts", "@/lib/connectors/pipeline"],
      ["src/lib/connectors/alpaca/act.ts", "../pipeline"],
      ["src/lib/mcp.ts", "./connectors/pipeline"],
      ["src/lib/connectors/cards.ts", "./pipeline"],
      ["src/lib/connectors/cards.ts", "./pipeline.ts"],
      ["src/app/api/mcp/route.ts", "../../../lib/connectors/pipeline"],
    ] as const) {
      expect(
        calls(path, `import { answerAction } from "${specifier}";\n${use}`),
        specifier,
      ).toEqual([path]);
      expect(
        calls(path, `const { answerAction } = await import("${specifier}");\n${use}`),
        specifier,
      ).toEqual([path]);
      expect(
        calls(path, `const { answerAction } = require("${specifier}");\n${use}`),
        specifier,
      ).toEqual([path]);
    }
    // A namesake from somewhere else, or the name in a comment only, is nobody's caller.
    expect(
      calls("src/app/taxes/x.ts", `import { answerAction } from "./pipeline";\n${use}`),
    ).toEqual([]);
    expect(
      calls("src/lib/x.ts", `import { listActions } from "./connectors/pipeline";\n// ${use}`),
    ).toEqual([]);
  });

  it("is never handed on whole: no re-export, no namespace import, no import() of its modules", () => {
    for (const core of [PIPELINE, CONSENT, "src/lib/connectors/stuck.ts"]) {
      expect(handsOn(core), core).toEqual([]);
    }
    // What it catches.
    const barrel = (code: string) =>
      handsOn(PIPELINE, [{ path: "src/lib/connectors/index.ts", code }]);
    for (const code of [
      'export * from "./pipeline";',
      'export { answerAction } from "./pipeline";',
      'export * as core from "./pipeline";',
      'import * as core from "./pipeline";',
      'const core = await import("./pipeline");',
      'const core = require("@/lib/connectors/pipeline");',
    ]) {
      expect(barrel(code), code).toEqual(["src/lib/connectors/index.ts"]);
    }
    expect(barrel('import { listActions } from "./pipeline";')).toEqual([]);
  });

  it("only the settings page's own actions answer a move: the person's yes, signed in", () => {
    expect(usersOf("answerAction", PIPELINE)).toEqual([SETTINGS]);
    expect(readFileSync(SETTINGS, "utf8")).toMatch(/const user = await requireUser\(\);/);
  });

  it("only the settings page's own actions cancel a move", () => {
    expect(usersOf("cancelAction", PIPELINE)).toEqual([SETTINGS]);
  });

  it("only the jobs queue runs a move, after its hold", () => {
    expect(usersOf("executeAction", PIPELINE)).toEqual(["src/lib/jobs.ts"]);
  });

  it("only the pipeline opens the lock", () => {
    expect(usersOf("withGrant", "src/lib/connectors/gate.ts")).toEqual([PIPELINE]);
  });

  it("only the settings page's own actions allow an adapter or take a permission back", () => {
    for (const name of ["grantConsent", "revokeConsent", "revokeGrant"]) {
      expect(usersOf(name, CONSENT), name).toEqual([SETTINGS]);
    }
  });

  // Each has no caller yet. Whoever adds one names it here: the grant screen (step 307) and what
  // proposes a move (step 300's rule, step 302's cards, step 307's server).
  it("nothing gives an AI a grant or proposes a move yet", () => {
    expect(usersOf("grantAccess", CONSENT)).toEqual([]);
    expect(usersOf("planAction", PIPELINE)).toEqual([]);
  });

  // Step 302: a partner's events, each applied once, move a move on. Alpaca's events cron reaches
  // it through src/lib/connectors/alpaca/events.ts (src/lib/connectors/alpaca/callers.test.ts).
  it("only the partner events' router applies a partner's event", () => {
    expect(usersOf("applyPartnerEvent", PIPELINE)).toEqual(["src/lib/connectors/events.ts"]);
  });

  it("only the admin's own action marks a stuck move", () => {
    expect(usersOf("markStuck", "src/lib/connectors/stuck.ts")).toEqual([
      "src/app/admin/connectors/actions.ts",
    ]);
  });

  it("answering takes no grant: an AI's grant reaches planAction only", () => {
    const source = readFileSync(PIPELINE, "utf8");
    const signature = (name: string) => {
      const start = source.indexOf(`export async function ${name}(`);
      return source.slice(start, source.indexOf("): Promise<", start));
    };
    expect(signature("planAction")).toMatch(/\bgrant\?: ProposedBy\b/);
    for (const name of ["answerAction", "executeAction", "cancelAction"]) {
      expect(signature(name), name).not.toMatch(/\bgrant\b/);
    }
  });
});

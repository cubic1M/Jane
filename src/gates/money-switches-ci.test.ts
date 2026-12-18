import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moneySwitchFlags } from "../../.github/scripts/gates/core.mjs";
import { envReadsIn, splitCode, unlistedIn } from "../../.github/scripts/gates/money-switches.mjs";

// CI's flag on the real-money switches (spec step 308): what it flags and what it leaves alone, then
// the real script on real commits, its PR comment included. A flag, never a block (founder, 11-06).

const REAL_MONEY = [
  "// The real-money switches.",
  "export const REAL_MONEY_MOVEMENT = false;",
  "export const REAL_TRADING = false;",
  "export const REAL_CONNECTORS: readonly string[] = [];",
  "export const HUMAN_REVIEW_READY = false;",
  "export const REAL_ACCOUNT_AGENT_OPT_IN = false;",
  "",
].join("\n");
const CONCIERGE = [
  "export const TURNAROUND_BUSINESS_DAYS = 1;",
  "export const CONCIERGE_ACTIONS = { realAccounts: false, demo: true } as const;",
  "",
].join("\n");

// Main, as far as these flags read it.
const MAIN: Record<string, string> = {
  "src/config/real-money.ts": REAL_MONEY,
  "src/config/concierge.ts": CONCIERGE,
  "src/config/advice.ts": "export const REAL_ACCOUNT_ADVICE = false;\n",
  "src/config/money-movement.ts":
    'export { REAL_MONEY_MOVEMENT } from "./real-money";\nexport const TRANSFER_DELAY_DAYS = 1;\n',
  "src/config/prefill-flags.ts":
    "export const PREFILL_SHEET = { realAccounts: false, sample: true } as const;\n",
  "src/lib/partner.ts": 'import { REAL_MONEY_MOVEMENT } from "@/config/money-movement";\n',
};

type Change = { status: string; file: string; from?: string };

// The flags on a PR that leaves main's files as `head` has them (null deletes one).
function flagsFor(head: Record<string, string | null>, changes?: Change[], base = MAIN) {
  const after: Record<string, string | null> = { ...base, ...head };
  const changed =
    changes ??
    Object.keys(head).map((file) => ({
      status: head[file] === null ? "D" : file in base ? "M" : "A",
      file,
    }));
  return moneySwitchFlags(changed, (side: string, file: string) =>
    side === "base" ? (base[file] ?? null) : (after[file] ?? null),
  );
}

const flip = (from: string, to: string) => REAL_MONEY.replace(from, to);

describe("flags", () => {
  it.each([
    [
      "src/config/real-money.ts",
      flip("REAL_TRADING = false", "REAL_TRADING = true"),
      "REAL_TRADING",
    ],
    ["src/config/real-money.ts", flip("= [];", '= ["alpaca"];'), "REAL_CONNECTORS"],
    ["src/config/real-money.ts", flip("READY = false", "READY = true"), "HUMAN_REVIEW_READY"],
    ["src/config/real-money.ts", flip("OPT_IN = false", "OPT_IN = true"), "OPT_IN"],
    ["src/config/advice.ts", "export const REAL_ACCOUNT_ADVICE = true;\n", "REAL_ACCOUNT_ADVICE"],
    [
      "src/config/concierge.ts",
      CONCIERGE.replace("realAccounts: false", "realAccounts: true"),
      "realAccounts",
    ],
  ])("a switch turned on: %s, %#", (file, text, name) => {
    const flags = flagsFor({ [file]: text });
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatch(new RegExp(`^${file}: \\S*${name} isn't off`));
  });

  it.each([
    'REAL_TRADING = process.env.TRADING === "1"',
    "REAL_TRADING = !false",
    "REAL_TRADING = Boolean(0)",
  ])("a value it can't read, which counts as on: %s", (value) => {
    const flags = flagsFor({ "src/config/real-money.ts": flip("REAL_TRADING = false", value) });
    expect(flags).toEqual([expect.stringContaining("REAL_TRADING isn't off")]);
  });

  it("a switch declared with let, which another line could change", () => {
    const text = flip("export const REAL_TRADING", "export let REAL_TRADING");
    expect(flagsFor({ "src/config/real-money.ts": text })).toEqual([
      "src/config/real-money.ts: REAL_TRADING isn't off (let REAL_TRADING)",
    ]);
  });

  it("a switch removed, or its file deleted", () => {
    const removed = flip("export const REAL_TRADING = false;\n", "");
    expect(flagsFor({ "src/config/real-money.ts": removed })).toEqual([
      "src/config/real-money.ts: REAL_TRADING is gone",
    ]);
    expect(flagsFor({ "src/config/real-money.ts": null })).toHaveLength(5);
    const key = CONCIERGE.replace("realAccounts: false, ", "");
    expect(flagsFor({ "src/config/concierge.ts": key })).toEqual([
      "src/config/concierge.ts: CONCIERGE_ACTIONS.realAccounts is gone",
    ]);
  });

  it("a switch moved to another file, which also declares it outside its own", () => {
    const flags = flagsFor({
      "src/config/real-money.ts": flip("export const REAL_TRADING = false;\n", ""),
      "src/config/trading.ts": "export const REAL_TRADING = false;\n",
    });
    expect(flags).toEqual([
      "src/config/real-money.ts: REAL_TRADING is gone, moved to src/config/trading.ts",
      "src/config/trading.ts:1: REAL_TRADING is declared here, not in src/config/real-money.ts",
    ]);
  });

  it("the switch file renamed", () => {
    const changes = [
      { status: "R", from: "src/config/real-money.ts", file: "src/config/money.ts" },
    ];
    const flags = flagsFor(
      { "src/config/real-money.ts": null, "src/config/money.ts": REAL_MONEY },
      changes,
    );
    expect(flags).toContain(
      "src/config/real-money.ts: REAL_TRADING is gone, moved to src/config/money.ts",
    );
    expect(flags.filter((f: string) => f.includes("is gone"))).toHaveLength(5);
  });

  it("a listed switch declared again elsewhere, shadowing the locked one", () => {
    const shadow =
      "export const REAL_MONEY_MOVEMENT = true;\nexport const TRANSFER_DELAY_DAYS = 1;\n";
    expect(flagsFor({ "src/config/money-movement.ts": shadow })).toEqual([
      "src/config/money-movement.ts:1: REAL_MONEY_MOVEMENT is declared here, not in src/config/real-money.ts",
    ]);
  });

  it("an unlisted new REAL_ name, or realAccounts key, in a changed file under src/", () => {
    expect(
      flagsFor({ "src/lib/payouts.ts": "const a = 1;\nexport const REAL_PAYOUTS = true;\n" }),
    ).toEqual([
      "src/lib/payouts.ts:2: REAL_PAYOUTS is in neither list of switches and look-alikes",
    ]);
    expect(
      flagsFor({ "src/config/bill-pay.ts": 'export const BILL_PAY = { "realAccounts": true };\n' }),
    ).toEqual(["src/config/bill-pay.ts:1: BILL_PAY.realAccounts is in neither list for this file"]);
  });

  it("a read of a REAL_ env var, in any changed code", () => {
    expect(
      flagsFor({
        "src/lib/trading.ts": 'export const on = process.env.REAL_TRADING === "1";\n',
        "scripts/x.mjs": 'const { REAL_SWEEP } = process.env;\nconst b = env["REAL_ORDERS"];\n',
      }),
    ).toEqual([
      "src/lib/trading.ts:1: reads REAL_TRADING from the environment, and a switch is a code constant, never an env var",
      "scripts/x.mjs:1: reads REAL_SWEEP from the environment, and a switch is a code constant, never an env var",
      "scripts/x.mjs:2: reads REAL_ORDERS from the environment, and a switch is a code constant, never an env var",
    ]);
  });
});

describe("doesn't flag", () => {
  it("other edits in the switches' files", () => {
    expect(
      flagsFor({ "src/config/real-money.ts": `// Read the spec first.\n${REAL_MONEY}` }),
    ).toEqual([]);
    expect(
      flagsFor({ "src/config/concierge.ts": CONCIERGE.replace("DAYS = 1", "DAYS = 2") }),
    ).toEqual([]);
    expect(flagsFor({ "src/config/real-money.ts": flip("= false;", "= false as const;") })).toEqual(
      [],
    );
  });

  it("src/config/money-movement.ts's tuning, or a caller of a switch", () => {
    const tuning = MAIN["src/config/money-movement.ts"].replace("DAYS = 1", "DAYS = 2");
    expect(flagsFor({ "src/config/money-movement.ts": tuning })).toEqual([]);
    const caller = 'import { REAL_TRADING } from "@/config/real-money";\nif (REAL_TRADING) go();\n';
    expect(flagsFor({ "src/lib/partner.ts": caller })).toEqual([]);
  });

  it("the look-alikes", () => {
    const on = "export const PREFILL_SHEET = { realAccounts: true, sample: true } as const;\n";
    expect(flagsFor({ "src/config/prefill-flags.ts": on })).toEqual([]);
    const reads = [
      "export const STEP = REAL_STEP_CENTS;",
      'const on = PREFILL_SHEET[sample ? "sample" : "realAccounts"];',
      "const x = CONCIERGE_ACTIONS.realAccounts;",
    ].join("\n");
    expect(flagsFor({ "src/lib/x.ts": reads })).toEqual([]);
  });

  it("a test's mock, or a test setting an env var", () => {
    const mock = [
      'vi.mock("@/config/concierge", () => ({ CONCIERGE_ACTIONS: { realAccounts: true } }));',
      'vi.stubEnv("REAL_TRADING", "1");',
      "const REAL_FAKE = process.env.REAL_FAKE;",
    ].join("\n");
    expect(
      flagsFor({
        "src/lib/x.test.ts": mock,
        "src/lib/x.integration.test.tsx": mock,
        "e2e/x.spec.ts": mock,
      }),
    ).toEqual([]);
  });

  it("names in comments or docs, or a name the file already had", () => {
    const comment =
      "// REAL_PAYOUTS waits for a partner.\n/* process.env.REAL_X */ export const a = 1;\n";
    expect(flagsFor({ "src/lib/x.ts": comment, "docs/x.md": "REAL_PAYOUTS = true" })).toEqual([]);
    const base = { ...MAIN, "src/lib/old.ts": "export const REAL_OLD = 1;\n" };
    expect(flagsFor({ "src/lib/old.ts": "export const REAL_OLD = 2;\n" }, undefined, base)).toEqual(
      [],
    );
  });

  it('"REAL_" alone, which names nothing', () => {
    expect(
      flagsFor({ "src/lib/x.ts": 'export const real = (n: string) => n.startsWith("REAL_");\n' }),
    ).toEqual([]);
  });
});

// A switch is a plain value at run time (as const and readonly are only types), so another file can
// change it, or give its name to another value, without touching its declaration.
describe("a switch changed or renamed outside its file", () => {
  const CONCIERGE_FILE = "src/config/concierge.ts";
  const REAL_MONEY_FILE = "src/config/real-money.ts";

  it.each([
    [
      "src/lib/a.ts",
      'import { CONCIERGE_ACTIONS } from "@/config/concierge";\n(CONCIERGE_ACTIONS as any).realAccounts = true;\n',
      "2: CONCIERGE_ACTIONS",
      CONCIERGE_FILE,
    ],
    [
      "src/lib/a.ts",
      'import * as c from "@/config/concierge";\n(c.CONCIERGE_ACTIONS as Record<string, boolean>).realAccounts ||= true;\n',
      "2: CONCIERGE_ACTIONS",
      CONCIERGE_FILE,
    ],
    [
      "src/lib/a.ts",
      'CONCIERGE_ACTIONS["realAccounts"] = true;\n',
      "1: CONCIERGE_ACTIONS",
      CONCIERGE_FILE,
    ],
    [
      "src/lib/a.ts",
      "Object.assign(CONCIERGE_ACTIONS, { demo: false });\n",
      "1: CONCIERGE_ACTIONS",
      CONCIERGE_FILE,
    ],
    [
      "src/lib/a.ts",
      '(REAL_CONNECTORS as string[]).push("alpaca");\n',
      "1: REAL_CONNECTORS",
      REAL_MONEY_FILE,
    ],
    [
      "src/config/money-movement.ts",
      "const on = true;\nexport { on as REAL_MONEY_MOVEMENT };\n",
      "2: REAL_MONEY_MOVEMENT",
      REAL_MONEY_FILE,
    ],
    [
      "src/lib/b.ts",
      'export { REAL_TRADING as REAL_MONEY_MOVEMENT } from "@/config/real-money";\n',
      "1: REAL_MONEY_MOVEMENT",
      REAL_MONEY_FILE,
    ],
  ])("flags %s: %#", (file, text, where, home) => {
    expect(flagsFor({ [file]: text })).toEqual([
      `${file}:${where} is changed or renamed here, outside ${home}`,
    ]);
  });

  it("doesn't flag reading one, its type, a copy, or importing it under another name", () => {
    const reads = [
      'import { REAL_TRADING as trading } from "@/config/real-money";',
      "const state = { x: 0 };",
      "state.x = 1;",
      "if (CONCIERGE_ACTIONS.realAccounts === true || REAL_CONNECTORS.includes(id)) go();",
      "if (!CONCIERGE_ACTIONS.realAccounts) state.x = 2;",
      "const n = REAL_CONNECTORS.length >= 1 ? 1 : 0;",
      'type On = (typeof CONCIERGE_ACTIONS)["realAccounts"];',
      'const t: typeof CONCIERGE_ACTIONS["realAccounts"] = false;',
      "const copy = { ...CONCIERGE_ACTIONS, demo: false };",
    ].join("\n");
    expect(flagsFor({ "src/lib/x.ts": reads })).toEqual([]);
  });
});

describe("the env scan", () => {
  const reads = (text: string) => envReadsIn(text).map((r: { name: string }) => r.name);

  it("finds a NEXT_PUBLIC_ read, another name for process.env, and import.meta.env", () => {
    expect(reads('const a = process.env.NEXT_PUBLIC_REAL_TRADING === "1";')).toEqual([
      "NEXT_PUBLIC_REAL_TRADING",
    ]);
    expect(reads("const e = process.env;\nconst b = e.REAL_TRADING;")).toEqual(["REAL_TRADING"]);
    expect(reads("const { REAL_TRADING } = import.meta.env;")).toEqual(["REAL_TRADING"]);
    expect(
      reads('const m = import.meta.env;\nconst { REAL_Y } = m;\nconst z = m?.["REAL_Z"];'),
    ).toEqual(["REAL_Y", "REAL_Z"]);
    expect(reads("const env = process.env;\nconst q = env.REAL_Q;")).toEqual(["REAL_Q"]);
  });

  it("flags them in any changed code, an unlisted name in scripts/ too", () => {
    expect(
      flagsFor({ "scripts/a.mjs": "const e = process.env;\nif (e.REAL_SWEEP) go();\n" }),
    ).toEqual([
      "scripts/a.mjs:2: reads REAL_SWEEP from the environment, and a switch is a code constant, never an env var",
    ]);
  });

  it("leaves a name that only ends in REAL_ alone, and a read in a string", () => {
    expect(reads("const u = process.env.UNREAL_X;")).toEqual([]);
    expect(reads('const s = "process.env.REAL_X";')).toEqual([]);
  });
});

// A realAccounts key that holds data still needs its look-alike entry, as the parameter of
// monthlyNetWorth and the local in computeBetaMetrics have (spec step 308): the list names every
// realAccounts declaration, so a new one is a founder's edit to the list.
describe("a realAccounts key that holds data", () => {
  it("is flagged like a switch until the list names it", () => {
    expect(
      flagsFor({
        "src/lib/gate-one.ts": "export type Counts = { realAccounts: number; demo: number };\n",
      }),
    ).toEqual(["src/lib/gate-one.ts:1: Counts.realAccounts is in neither list for this file"]);
  });
});

describe("reading code, not comments", () => {
  it("blanks comments and keeps strings, line for line", () => {
    const { code, bare } = splitCode('const a = "x // y"; // z\n/* b */ const c = /["]/;\n');
    expect(code).toBe('const a = "x // y";     \n        const c = /["]/;\n');
    expect(bare).toBe('const a = "      ";     \n        const c = /   /;\n');
  });

  it("doesn't read a name a comment breaks across two lines (src/lib/jane-agent/decision.ts)", () => {
    const text = "// on a real account it gives the facts (REAL_ACCOUNT_\n// ADVICE stays off).\n";
    expect(unlistedIn("src/lib/d.ts", text)).toEqual([]);
  });

  it.each([
    "const re = /[\"']/; const x = REAL_NEW;",
    'const u = "https://x"; const x = REAL_NEW;',
    "const t = `a // ${`b ${REAL_NEW}`}`; // REAL_NOT_THIS",
    "const e = <p>Read</p>; // REAL_NOT_THIS\nconst x = REAL_NEW;",
    "const d = (e) / f / g; // REAL_NOT_THIS\nconst x = REAL_NEW;",
  ])("finds code past strings, regexes, templates and JSX: %s", (text) => {
    expect(unlistedIn("src/lib/r.tsx", text).map((u: { name: string }) => u.name)).toEqual([
      "REAL_NEW",
    ]);
  });

  it("finds nothing to flag in the gates' and the hook's own code", () => {
    for (const file of [
      ".github/scripts/gates/money-switches.mjs",
      ".github/scripts/gates/core.mjs",
      ".github/scripts/gates/cli.mjs",
      ".claude/hooks/deny.mjs",
    ]) {
      expect(envReadsIn(readFileSync(file, "utf8")), file).toEqual([]);
    }
  });
});

// The gates as CI runs them: the real script, on real commits in a throwaway repo.
const CLI = resolve(".github/scripts/gates/cli.mjs");

describe("on real commits", () => {
  let repo = "";
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  };
  const judge = (base: string) => {
    const prFile = `${repo}.pr.json`;
    const pr = { title: "x", body: "", branch: "lane", labels: [], author: "shared" };
    writeFileSync(prFile, JSON.stringify(pr));
    const result = spawnSync(
      process.execPath,
      [CLI, "--pr-json", prFile, "--base", base, "--head", "HEAD"],
      {
        cwd: repo,
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: "/tmp" } as unknown as NodeJS.ProcessEnv,
      },
    );
    rmSync(prFile);
    return result;
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), "gates-money-"));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.test");
    git("config", "user.name", "t");
    for (const [file, text] of Object.entries(MAIN)) write(file, text);
    commit();
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it("flags a switch turned on, in the summary, and exits 0", () => {
    const base = git("rev-parse", "HEAD");
    write("src/config/real-money.ts", flip("REAL_TRADING = false", "REAL_TRADING = true"));
    commit();
    const result = judge(base);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Real-money switches changed (a flag, not a block): 1");
    expect(result.stdout).toContain("  - src/config/real-money.ts: REAL_TRADING isn't off (true)");
    expect(result.stdout).toContain("Protected files changed (a flag, not a block): 1");
  });

  it("counts none for another edit in the switch file", () => {
    const base = git("rev-parse", "HEAD");
    write("src/config/real-money.ts", `// Read the spec first.\n${REAL_MONEY}`);
    commit();
    const result = judge(base);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Real-money switches changed (a flag, not a block): 0");
    expect(result.stdout).toContain("Protected files changed (a flag, not a block): 1");
  });

  // The PR comment ("Worth a look"), through a stand-in gh that has no comments yet and keeps the
  // arguments of each call it's asked to make.
  const comment = (base: string) => {
    const bin = mkdtempSync(join(tmpdir(), "gates-gh-"));
    const calls = join(bin, "calls");
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/sh",
        'if [ "$1" = api ] && [ "$2" = --paginate ]; then echo "[[]]"; exit 0; fi',
        'for arg in "$@"; do printf "%s\\0" "$arg"; done >> "$GH_CALLS"',
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "gh"), 0o755);
    const prFile = `${repo}.pr.json`;
    const pr = { title: "x", body: "", branch: "lane", labels: [], author: "shared" };
    writeFileSync(prFile, JSON.stringify(pr));
    try {
      const args = [
        "--pr",
        "7",
        "--pr-json",
        prFile,
        "--comment",
        "--base",
        base,
        "--head",
        "HEAD",
      ];
      const result = spawnSync(process.execPath, [CLI, ...args], {
        cwd: repo,
        encoding: "utf8",
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          HOME: "/tmp",
          GITHUB_REPOSITORY: "o/r",
          GH_CALLS: calls,
        } as unknown as NodeJS.ProcessEnv,
      });
      const posted = existsSync(calls) ? readFileSync(calls, "utf8").split("\0").slice(0, -1) : [];
      return {
        status: result.status,
        posted,
        body: posted.find((a) => a.startsWith("body=")) ?? "",
      };
    } finally {
      rmSync(prFile);
      rmSync(bin, { recursive: true, force: true });
    }
  };

  it("posts the comment with a section for the switches, when nothing else is flagged", () => {
    const base = git("rev-parse", "HEAD");
    write("src/config/real-money.ts", flip("REAL_TRADING = false", "REAL_TRADING = true"));
    commit();
    const { status, posted, body } = comment(base);
    expect(status).toBe(0);
    expect(posted.slice(0, 3)).toEqual(["api", "repos/o/r/issues/7/comments", "-f"]);
    expect(body).toContain("Worth a look");
    expect(body).toContain("**Real-money switches changed.**");
    expect(body).toContain("src/config/real-money.ts: REAL_TRADING isn't off (true)");
    expect(body).not.toContain("**Sensitive files changed.**");
  });

  it("puts the section first, beside the others", () => {
    const base = git("rev-parse", "HEAD");
    write("src/config/real-money.ts", flip("REAL_TRADING = false", "REAL_TRADING = true"));
    write("src/lib/guardrails.ts", "export const checked = true;\n");
    commit();
    const { body } = comment(base);
    const money = body.indexOf("**Real-money switches changed.**");
    expect(money).toBeGreaterThan(0);
    expect(money).toBeLessThan(body.indexOf("**Sensitive files changed.**"));
  });

  it("posts nothing when nothing is flagged", () => {
    const base = git("rev-parse", "HEAD");
    write("src/config/real-money.ts", `// Read the spec first.\n${REAL_MONEY}`);
    commit();
    const { status, posted } = comment(base);
    expect(status).toBe(0);
    expect(posted).toEqual([]);
  });
});

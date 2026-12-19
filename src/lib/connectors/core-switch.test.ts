import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isCodeFile,
  isTestCode,
  splitCode,
} from "../../../.github/scripts/gates/money-switches.mjs";

// The permission core's own switch (coreOn in ./registry.ts), with the constant in place: on only
// where the code constant says so, for the kind of place NODE_ENV names. No environment variable
// turns it on, whatever it is called and whether it is handed in or read from the process's own,
// and NODE_ENV is the only one it reads.

const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { fakeTwin } from "./__fixtures__/connectors";
import { coreOn, whyUnavailable } from "./registry";

type Env = Record<string, string | undefined>;

const REGISTRY = "src/lib/connectors/registry.ts";
const STATUS = "src/lib/connectors/status.ts";
const CONSENT = "src/lib/connectors/consent.ts";
const PIPELINE = "src/lib/connectors/pipeline.ts";
const ACTIONS = "src/app/settings/connections/actions.ts";
// A file's code, comments aside: a comment that names the environment doesn't read it.
const codeOf = (path: string) => splitCode(readFileSync(path, "utf8")).code;
// The environment under another name than `process`.
const OTHER_WAYS_TO_IT = /\bimport\.meta\b|\bglobalThis\b/;

// Every name someone might try, set to every way of saying yes.
const TRIED = Object.fromEntries(
  ["CONNECTORS", "PERMISSION_CORE", "CORE_ON", "REAL_CONNECTORS", "NEXT_PUBLIC_CONNECTORS"].map(
    (name) => [name, "1"],
  ),
);

// An environment that says yes under every name it could be asked for, tried above or not: only
// NODE_ENV is what the test gives it. Whatever a read is called, this answers it.
const yesToEverything = (nodeEnv: string): Env =>
  new Proxy<Env>(
    {},
    {
      get: (_env, name) =>
        name === "NODE_ENV" ? nodeEnv : typeof name === "string" ? "1" : undefined,
      has: () => true,
    },
  );

// The constant's settings, each with the kind of place it keeps the core off in.
const OFF_IN: [core: unknown, nodeEnv: string][] = [
  [{ production: false, local: true }, "production"],
  [{ production: true, local: false }, "test"],
  [{ production: true, local: false }, "development"],
  [{ production: false, local: false }, "production"],
  [{ production: false, local: false }, "test"],
  // Not there at all, as today.
  [undefined, "production"],
  [undefined, "test"],
];

// A twin on sample data: the one adapter a switched-on core would open to anyone.
const twin = fakeTwin().connector;
const sample = { userId: "user_demo", sampleData: true };

describe("the core's switch, with the constant in place", () => {
  it("follows the constant for where it runs", () => {
    locks.core = { production: false, local: true };
    expect(coreOn({ NODE_ENV: "test" })).toBe(true);
    expect(coreOn({ NODE_ENV: "development" })).toBe(true);
    expect(coreOn({ NODE_ENV: "production" })).toBe(false);
    locks.core = { production: true, local: false };
    expect(coreOn({ NODE_ENV: "production" })).toBe(true);
    expect(coreOn({ NODE_ENV: "test" })).toBe(false);
  });

  it("is turned on by no environment variable where the constant keeps it off", () => {
    locks.core = { production: false, local: true };
    expect(coreOn({ NODE_ENV: "production", ...TRIED })).toBe(false);
    locks.core = { production: true, local: false };
    expect(coreOn({ NODE_ENV: "test", ...TRIED })).toBe(false);
    expect(coreOn({ NODE_ENV: "development", ...TRIED })).toBe(false);
    locks.core = { production: false, local: false };
    expect(coreOn({ NODE_ENV: "production", ...TRIED })).toBe(false);
    expect(coreOn({ NODE_ENV: "test", ...TRIED })).toBe(false);
  });

  it("reads NODE_ENV and nothing else from the environment", () => {
    const read: string[] = [];
    const watched = (env: Record<string, string | undefined>) =>
      new Proxy(env, {
        get(target, key) {
          if (typeof key === "string") read.push(key);
          return Reflect.get(target, key);
        },
      });
    for (const core of [
      { production: false, local: true },
      { production: true, local: false },
      undefined,
    ]) {
      locks.core = core;
      coreOn(watched({ NODE_ENV: "production", ...TRIED }));
      coreOn(watched({ NODE_ENV: "test", ...TRIED }));
    }
    expect([...new Set(read)]).toEqual(["NODE_ENV"]);
  });

  it("is turned on by no name at all: an environment that says yes to everything", () => {
    for (const [core, nodeEnv] of OFF_IN) {
      locks.core = core;
      const why = `${JSON.stringify(core)} in ${nodeEnv}`;
      expect(coreOn(yesToEverything(nodeEnv)), why).toBe(false);
      expect(whyUnavailable(twin, sample, yesToEverything(nodeEnv)), why).toBe("off");
    }
    // The constant still decides: on where it says, and only there.
    locks.core = { production: true, local: false };
    expect(coreOn(yesToEverything("production"))).toBe(true);
  });
});

// The tests above hand the environment in. The core's callers don't: they leave the argument out,
// and the process's own environment is read. A read straight from it, under any name, would pass
// every test above.
describe("the core's switch against the process's own environment", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is turned on by none of the tried names, set for real", () => {
    for (const name of Object.keys(TRIED)) vi.stubEnv(name, "1");
    for (const [core, nodeEnv] of OFF_IN) {
      vi.stubEnv("NODE_ENV", nodeEnv);
      locks.core = core;
      const why = `${JSON.stringify(core)} in ${nodeEnv}`;
      expect(coreOn(), why).toBe(false);
      expect(whyUnavailable(twin, sample), why).toBe("off");
    }
    // The constant still decides, with all of them set.
    vi.stubEnv("NODE_ENV", "production");
    locks.core = { production: true, local: false };
    expect(coreOn()).toBe(true);
    expect(whyUnavailable(twin, sample)).not.toBe("off");
  });

  // The process's environment swapped for one that says yes to everything, for one call that
  // awaits nothing, so nothing else reads it meanwhile.
  function asTheProcessEnvironment<T>(env: Env, run: () => T): T {
    const own = Object.getOwnPropertyDescriptor(process, "env")!;
    Object.defineProperty(process, "env", { ...own, value: env });
    try {
      return run();
    } finally {
      Object.defineProperty(process, "env", own);
    }
  }

  it("is turned on by no name at all, set for real", () => {
    const before = process.env;
    for (const [core, nodeEnv] of OFF_IN) {
      locks.core = core;
      const why = `${JSON.stringify(core)} in ${nodeEnv}`;
      const env = yesToEverything(nodeEnv);
      expect(
        asTheProcessEnvironment(env, () => coreOn()),
        why,
      ).toBe(false);
      expect(
        asTheProcessEnvironment(env, () => whyUnavailable(twin, sample)),
        why,
      ).toBe("off");
    }
    // The swap is real (the constant's "on" is read through it), and it is put back.
    locks.core = { production: true, local: false };
    expect(asTheProcessEnvironment(yesToEverything("production"), () => coreOn())).toBe(true);
    expect(asTheProcessEnvironment(yesToEverything("test"), () => coreOn())).toBe(false);
    expect(asTheProcessEnvironment(yesToEverything("test"), () => process.env.ANYTHING)).toBe("1");
    expect(process.env).toBe(before);
    expect(process.env.ANYTHING).toBeUndefined();
  });
});

// And in the code itself, comments aside: ./registry.ts names the process's environment only as the
// default of an `env` argument, reads NODE_ENV off it and nothing else, and decides the switch from
// the locked file's constant alone. A change to these lines is a change to the core's switch: it is
// the founders' to make, and this test is where it shows.
describe("the core's switch in the source", () => {
  const code = codeOf(REGISTRY);

  it("names the process's environment twice, each time as the default of an `env` argument", () => {
    expect(code.match(/\bprocess\b/g)).toHaveLength(2);
    expect(code.match(/\benv: Env = process\.env\b/g)).toHaveLength(2);
    expect(code).not.toMatch(OTHER_WAYS_TO_IT);
  });

  it("reads NODE_ENV off it and nothing else, and hands it on only to the kill switches", () => {
    const keys = [...code.matchAll(/\benv\s*(?:\?\.|\.)\s*([\w$]+)/g)].map((match) => match[1]);
    expect(keys).toEqual(["NODE_ENV"]);
    // Every other mention of `env`: the two arguments' defaults, the core's own check and the
    // adapters stopped by id (CONNECTORS_KILLED, which only stops). Nothing indexes it, takes it
    // apart or keeps it.
    const rest = code
      .replaceAll("env: Env = process.env", "")
      .replaceAll("env.NODE_ENV", "")
      .replaceAll("coreOn(env)", "")
      .replaceAll("adaptersKilled(env)", "");
    expect(rest).not.toMatch(/\benv\b/);
  });

  it("decides from the locked file's constant alone: these lines, and no others", () => {
    expect(code).toContain('import * as realMoney from "@/config/real-money";');
    expect(code.match(/\brealMoney\b/g)).toHaveLength(2);
    expect(code).toContain(
      [
        "function coreSwitch(): CoreSwitch | null {",
        '  const value: unknown = Reflect.get(realMoney, "PERMISSION_CORE");',
        '  if (typeof value !== "object" || value === null) return null;',
        "  const { production, local } = value as Partial<CoreSwitch>;",
        '  return typeof production === "boolean" && typeof local === "boolean"',
        "    ? { production, local }",
        "    : null;",
        "}",
        "",
        "export function coreOn(env: Env = process.env): boolean {",
        "  const core = coreSwitch();",
        "  if (!core) return false;",
        '  return env.NODE_ENV === "production" ? core.production : core.local;',
        "}",
      ].join("\n"),
    );
    expect(code.match(/\bcoreSwitch\b/g)).toHaveLength(2);
  });

  it("is asked once more in ./registry.ts, by whyUnavailable, which takes its answer as it is", () => {
    // Its definition and that one line: nothing beside it can stand in for the switch.
    expect(code.match(/\bcoreOn\b/g)).toHaveLength(2);
    expect(code).toContain('\n  if (!coreOn(env)) return "off";\n');
  });
});

// The rest of the core asks coreOn or whyUnavailable and reads no environment for itself: a read
// beside the question (`coreOn() || process.env.X`) would turn the core on for that caller with
// ./registry.ts untouched.
describe("the core's switch and the rest of the core", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  const isAppCode = (path: string) =>
    isCodeFile(path) && !isTestCode(path) && !path.startsWith("src/generated/");

  it("names the process's environment nowhere but ./registry.ts and the admin's status view", () => {
    // The core's own code: its library, its config and its two pages.
    const core = [
      ...files("src/lib/connectors"),
      "src/config/connectors.ts",
      ...files("src/app/settings/connections"),
      ...files("src/app/admin/connectors"),
    ].filter(isAppCode);
    expect(core).toEqual(expect.arrayContaining([REGISTRY, STATUS, CONSENT, PIPELINE, ACTIONS]));
    const naming = Object.fromEntries(
      core
        .map((path) => [path, codeOf(path).match(/\bprocess\b/g)?.length ?? 0] as const)
        .filter(([, count]) => count > 0),
    );
    // A file that reads the environment (step 302's keys) is added here, which is the moment to
    // ask what it reads: a key's name, never a switch.
    expect(naming).toEqual({ [REGISTRY]: 2, [STATUS]: 1 });
    // The status view's one: the default of its own `env`, for which key names are set and who an
    // adapter is open to, as /admin/connectors lists them. It shows; it opens nothing.
    expect(codeOf(STATUS).match(/\benv = process\.env,/g)).toHaveLength(1);
    for (const path of core) expect(codeOf(path), path).not.toMatch(OTHER_WAYS_TO_IT);
  });

  it("asks the switch with no argument: no caller hands coreOn an environment of its own", () => {
    const fromRegistry = (path: string, from: string) =>
      (from.startsWith("@/") ? join("src", from.slice(2)) : join(dirname(path), from)) ===
      "src/lib/connectors/registry";
    // What a file's code says of coreOn beyond its import from the registry, under its own name,
    // and calls with nothing handed in: an argument, another name for it, the function passed on.
    const leftOver = (path: string, code: string) =>
      code
        .replaceAll(
          /\bimport\s*\{([^{}]*)\}\s*from\s*"([^"\n]*)"/g,
          (statement: string, names: string, from: string) =>
            fromRegistry(path, from)
              ? names
                  .split(",")
                  .filter((name) => name.trim() !== "coreOn")
                  .join(",")
              : statement,
        )
        .replaceAll("coreOn()", "")
        .split("\n")
        .filter((line) => /\bcoreOn\b/.test(line))
        .map((line) => line.trim());

    const askers = files("src")
      .filter((path) => isAppCode(path) && path !== REGISTRY)
      .filter((path) => readFileSync(path, "utf8").includes("coreOn"))
      .filter((path) => /\bcoreOn\b/.test(codeOf(path)));
    expect(askers).toEqual(expect.arrayContaining([CONSENT, ACTIONS]));
    for (const path of askers) expect(leftOver(path, codeOf(path)), path).toEqual([]);

    // The check sees each other way of asking, from wherever a file sits.
    const said = (code: string) => leftOver("src/app/somewhere/actions.ts", code);
    const imported = 'import { coreOn } from "@/lib/connectors/registry";\n';
    expect(said(`${imported}if (!coreOn()) notFound();`)).toEqual([]);
    expect(said('import { coreOn } from "../../lib/connectors/registry";\ncoreOn();')).toEqual([]);
    for (const other of [
      `${imported}if (!coreOn({ NODE_ENV: "development" })) notFound();`,
      `${imported}if (!coreOn(env)) notFound();`,
      `${imported}const ask = coreOn;`,
      'import { coreOn as on } from "@/lib/connectors/registry";',
      'import * as registry from "@/lib/connectors/registry";\nregistry.coreOn(env);',
      'export { coreOn } from "@/lib/connectors/registry";',
      'import { coreOn } from "@/lib/another/registry";',
    ]) {
      expect(said(other), other).toHaveLength(1);
    }
  });
});

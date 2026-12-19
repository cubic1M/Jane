import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The core's own switch is a code constant in step 308's locked file (src/config/real-money.ts),
// which Cameron adds; here it's mocked, both ways, and nothing else is.
const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { HUMAN_REVIEW_READY, REAL_CONNECTORS, REAL_TRADING } from "@/config/connectors";
import {
  KILL_SWITCH_VARS,
  adaptersKilled,
  mayChange,
  rememberStoredSwitches,
} from "@/config/kill-switches";
import { REAL_MONEY_MOVEMENT } from "@/config/money-movement";
import {
  MONEY_SWITCHES,
  declaresSwitch,
  splitCode,
} from "../../../.github/scripts/gates/money-switches.mjs";
import { fakeConnector, fakeSandbox, fakeTwin } from "./__fixtures__/connectors";
import { NoGrant, withGrant, type Grant } from "./gate";
import {
  allConnectors,
  buildRegistry,
  connectorById,
  coreOn,
  definitionProblems,
  realMoneyLock,
  useConnectorsForTests,
  whyUnavailable,
} from "./registry";
import type { ActContext } from "./types";

// The registry, the switches and the grant lock (spec step 309). Restored from b4adeb942 and
// reshaped: the core's switch is a code constant, never CONNECTORS; the trial check comes first.

const LOCAL = { NODE_ENV: "test" };
const real = { userId: "user_real", sampleData: false };
const sample = { userId: "user_demo", sampleData: true };
const trial = { userId: "trial_abc", sampleData: true };
const ownStatement = { userId: "trial_own_abc", sampleData: false };

beforeEach(() => {
  for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
  locks.core = { production: false, local: true };
});
afterEach(() => {
  vi.unstubAllEnvs();
  rememberStoredSwitches([]);
  useConnectorsForTests(null);
});

describe("the switches", () => {
  it("keep the core off unless the code constant turns it on where it runs", () => {
    locks.core = undefined;
    expect(coreOn(LOCAL)).toBe(false);
    expect(coreOn({ NODE_ENV: "production" })).toBe(false);
    locks.core = { production: false, local: true };
    expect(coreOn(LOCAL)).toBe(true);
    expect(coreOn({ NODE_ENV: "development" })).toBe(true);
    expect(coreOn({ NODE_ENV: "production" })).toBe(false);
    locks.core = { production: true, local: false };
    expect(coreOn({ NODE_ENV: "production" })).toBe(true);
    expect(coreOn(LOCAL)).toBe(false);
    // Anything it can't read as the two booleans is off.
    for (const odd of [true, "1", { production: "yes", local: 1 }, { local: true }, null]) {
      locks.core = odd;
      expect(coreOn(LOCAL), JSON.stringify(odd)).toBe(false);
    }
  });

  it("turn nothing on from the environment: CONNECTORS=1 is ignored", () => {
    locks.core = undefined;
    for (const env of [
      { CONNECTORS: "1" },
      { ...LOCAL, CONNECTORS: "1", PERMISSION_CORE: "1" },
      { NODE_ENV: "production", CONNECTORS: "1" },
    ]) {
      expect(coreOn(env), JSON.stringify(env)).toBe(false);
      const { connector } = fakeTwin();
      expect(whyUnavailable(connector, sample, env)).toBe("off");
    }
  });

  it("turn on no real adapter, real money, real orders or unreviewed advice in code", () => {
    expect(REAL_CONNECTORS).toEqual([]);
    expect(REAL_MONEY_MOVEMENT).toBe(false);
    expect(REAL_TRADING).toBe(false);
    // No qualified reviewer for investment or tax recommendations yet.
    expect(HUMAN_REVIEW_READY).toBe(false);
  });

  it("src/config/connectors.ts declares no switch: it re-exports step 308's and reads no env", () => {
    const source = readFileSync("src/config/connectors.ts", "utf8");
    for (const sw of MONEY_SWITCHES) expect(declaresSwitch(source, sw), sw.name).toBe(false);
    expect(source).toMatch(/export \{[^}]*REAL_CONNECTORS[^}]*\} from "\.\/real-money"/);
    expect(source).not.toMatch(/process\.env|\benv\./);
  });

  it("reads CONNECTORS_KILLED as a list of ids", () => {
    expect([...adaptersKilled({ CONNECTORS_KILLED: " fake_sandbox, ,other " })]).toEqual([
      "fake_sandbox",
      "other",
    ]);
    expect(adaptersKilled({}).size).toBe(0);
  });

  it("lets a reducing secret turn KILL_CONNECTORS on, never off", () => {
    expect(KILL_SWITCH_VARS).toContain("KILL_CONNECTORS");
    expect(mayChange("reduce", "connectors", true)).toBe(true);
    expect(mayChange("reduce", "connectors", false)).toBe(false);
    expect(mayChange("founder", "connectors", false)).toBe(true);
  });
});

describe("whyUnavailable", () => {
  const { connector: twin } = fakeTwin();
  const { connector: sandbox } = fakeSandbox();
  const { connector: realOne } = fakeConnector();

  it("refuses everything, twins included, while the core is off", () => {
    locks.core = undefined;
    for (const adapter of [twin, sandbox, realOne]) {
      for (const who of [real, sample, trial, ownStatement]) {
        expect(whyUnavailable(adapter, who, LOCAL)).not.toBeNull();
      }
    }
    // Off is why for everyone it would otherwise be open to.
    expect(whyUnavailable(twin, trial, LOCAL)).toBe("off");
    expect(whyUnavailable(twin, sample, LOCAL)).toBe("off");
    expect(whyUnavailable(sandbox, sample, LOCAL)).toBe("off");
    expect(whyUnavailable(realOne, real, LOCAL)).toBe("off");
  });

  it("asks who it is first: a trial person gets a twin on sample data, and nothing else", () => {
    expect(whyUnavailable(twin, trial, LOCAL)).toBeNull();
    // At b4adeb942 the sandbox check came first and let a trial person through to a sandbox.
    expect(whyUnavailable(sandbox, trial, LOCAL)).toBe("trial");
    expect(whyUnavailable(realOne, trial, LOCAL)).toBe("trial");
    expect(whyUnavailable(realOne, { ...trial, sampleData: false }, LOCAL)).toBe("trial");
  });

  it("asks who it is before any switch: off or killed, the answer for the wrong person is the same", () => {
    const wrong = [
      [sandbox, trial, "trial"],
      [realOne, trial, "trial"],
      [twin, ownStatement, "trial"],
      [twin, real, "sandbox_for_samples"],
      [sandbox, real, "sandbox_for_samples"],
      [realOne, sample, "real_for_real"],
    ] as const;
    const states: [string, () => void][] = [
      ["the core on", () => undefined],
      ["the core off", () => void (locks.core = undefined)],
      ["KILL_CONNECTORS", () => void vi.stubEnv("KILL_CONNECTORS", "1")],
    ];
    for (const [state, set] of states) {
      locks.core = { production: false, local: true };
      vi.stubEnv("KILL_CONNECTORS", "");
      set();
      for (const [adapter, who, why] of wrong) {
        expect(whyUnavailable(adapter, who, LOCAL), `${state}: ${adapter.id}`).toBe(why);
        const killedById = { ...LOCAL, CONNECTORS_KILLED: adapter.id };
        expect(whyUnavailable(adapter, who, killedById), `${state}: ${adapter.id}`).toBe(why);
      }
    }
  });

  it("gives someone trying Jane with their own statement not even a twin", () => {
    expect(whyUnavailable(twin, ownStatement, LOCAL)).toBe("trial");
    // Even if the caller wrongly said it was sample data.
    expect(whyUnavailable(twin, { ...ownStatement, sampleData: true }, LOCAL)).toBe("trial");
    expect(whyUnavailable(sandbox, ownStatement, LOCAL)).toBe("trial");
  });

  it("gives twins and sandboxes to sample people, and real people neither", () => {
    expect(whyUnavailable(twin, sample, LOCAL)).toBeNull();
    expect(whyUnavailable(sandbox, sample, LOCAL)).toBeNull();
    expect(whyUnavailable(twin, real, LOCAL)).toBe("sandbox_for_samples");
    expect(whyUnavailable(sandbox, real, LOCAL)).toBe("sandbox_for_samples");
  });

  it("keeps a real adapter from sample data, and off for real people until its switch", () => {
    expect(whyUnavailable(realOne, sample, LOCAL)).toBe("real_for_real");
    expect(whyUnavailable(realOne, real, LOCAL)).toBe("switched_off");
  });

  it("stops at KILL_CONNECTORS, the stored switch, or the id in CONNECTORS_KILLED", () => {
    vi.stubEnv("KILL_CONNECTORS", "1");
    expect(whyUnavailable(twin, sample, LOCAL)).toBe("killed");
    vi.stubEnv("KILL_CONNECTORS", "");
    rememberStoredSwitches(["connectors"]);
    expect(whyUnavailable(twin, sample, LOCAL)).toBe("killed");
    rememberStoredSwitches([]);
    expect(whyUnavailable(twin, sample, { ...LOCAL, CONNECTORS_KILLED: "fake_twin" })).toBe(
      "killed",
    );
    expect(whyUnavailable(twin, sample, { ...LOCAL, CONNECTORS_KILLED: "other" })).toBeNull();
  });
});

describe("realMoneyLock", () => {
  it("shuts a real adapter that moves money or trades, and nothing that reaches nobody real", () => {
    expect(realMoneyLock({ reach: "real", movesMoney: true })).toBe("no_real_money");
    expect(realMoneyLock({ reach: "real", movesMoney: false, trades: true })).toBe(
      "no_real_trading",
    );
    expect(realMoneyLock({ reach: "sandbox", movesMoney: true, trades: true })).toBeNull();
    expect(realMoneyLock({ reach: "none", movesMoney: true })).toBeNull();
  });
});

describe("the registry", () => {
  it("refuses an adapter whose definition doesn't hold together", () => {
    expect(definitionProblems(fakeConnector().connector)).toEqual([]);
    expect(definitionProblems(fakeTwin().connector)).toEqual([]);
    expect(definitionProblems(fakeConnector({ id: "Bad-Id" }).connector)).toContain(
      "id must be snake_case",
    );
    expect(definitionProblems(fakeConnector({ id: "account" }).connector)).toContain(
      "that id is kept for AI grants",
    );
    expect(
      definitionProblems(fakeConnector({ reach: "live" as unknown as "real" }).connector),
    ).toContain("reach must be none, sandbox or real");
    expect(definitionProblems(fakeTwin({ keys: ["ALPACA_BROKER_KEY_ID"] }).connector)).toContain(
      "a twin calls nobody, so it has no keys",
    );
    expect(definitionProblems(fakeConnector({ capabilities: ["prefill"] }).connector)).toContain(
      "act and the act capability go together",
    );
    expect(definitionProblems(fakeConnector({ prefill: undefined }).connector)).toContain(
      "prefill and the prefill capability go together",
    );
    expect(definitionProblems(fakeConnector({ scopes: [] }).connector)).toContain(
      "needs at least one consent scope",
    );
    const twice = [fakeConnector().connector, fakeConnector().connector];
    expect(() => buildRegistry(twice)).toThrow("registered twice");
  });

  it("registers no real adapter, and holds every registered one to its definition", () => {
    expect(allConnectors().filter((c) => c.reach === "real")).toEqual([]);
    for (const connector of allConnectors()) expect(definitionProblems(connector)).toEqual([]);
  });

  it("finds adapters by id", () => {
    useConnectorsForTests([fakeConnector().connector]);
    expect(connectorById("fake_transfers")?.name).toBe("Fake Transfers");
    expect(connectorById("nope")).toBeNull();
  });
});

describe("the gate", () => {
  const context = (
    actionId = "act_1",
    userId = "user_real",
    aiGrantId: string | null = null,
  ): ActContext => ({
    userId,
    actionId,
    idempotencyKey: `jane_${actionId}`,
    now: new Date(),
    today: "2026-12-18",
    aiGrantId,
  });
  const grant: Grant = {
    connectorId: "fake_transfers",
    actionId: "act_1",
    userId: "user_real",
    aiGrantId: null,
  };

  it("refuses an acting method called outside the pipeline's grant", async () => {
    const { connector: raw, calls } = fakeConnector();
    useConnectorsForTests([raw]);
    const connector = connectorById("fake_transfers")!;
    const draft = connector.prefill!({ to: "Savings", amountCents: 8412 });
    await expect(connector.act!(draft, context())).rejects.toThrow(NoGrant);
    await expect(connector.cancel!("ext_1", context())).rejects.toThrow(NoGrant);
    expect(calls.act).toHaveLength(0);
    expect(calls.cancel).toHaveLength(0);
  });

  it("needs the grant to name the same adapter, move, person and AI grant", async () => {
    const { connector: raw, calls } = fakeConnector();
    useConnectorsForTests([raw]);
    const connector = connectorById("fake_transfers")!;
    const draft = connector.prefill!({ to: "Savings", amountCents: 8412 });
    const act = (g: Grant, c: ActContext) => withGrant(g, () => connector.act!(draft, c));
    await expect(act({ ...grant, connectorId: "other" }, context())).rejects.toThrow(NoGrant);
    await expect(act(grant, context("act_2"))).rejects.toThrow(NoGrant);
    await expect(act(grant, context("act_1", "someone_else"))).rejects.toThrow(NoGrant);
    // A move an AI proposed runs under that AI's grant, and only that one.
    await expect(act(grant, context("act_1", "user_real", "grant_a"))).rejects.toThrow(NoGrant);
    await expect(
      act({ ...grant, aiGrantId: "grant_b" }, context("act_1", "user_real", "grant_a")),
    ).rejects.toThrow(NoGrant);
    await expect(
      act({ ...grant, aiGrantId: "grant_a" }, context("act_1", "user_real", "grant_a")),
    ).resolves.toMatchObject({ externalRef: "ext_act_1" });
    await expect(act(grant, context())).resolves.toMatchObject({ externalRef: "ext_act_1" });
    expect(calls.act).toHaveLength(2);
  });

  it("never acts for a trial person through an adapter that calls anybody, whatever grant is open", async () => {
    const trialId = "trial_abc";
    const open = (connectorId: string): Grant => ({ ...grant, connectorId, userId: trialId });
    const callOut = [fakeSandbox(), fakeConnector()];
    const twin = fakeTwin();
    useConnectorsForTests([...callOut, twin].map((fake) => fake.connector));
    for (const { connector: raw, calls } of callOut) {
      const connector = connectorById(raw.id)!;
      const draft = connector.prefill!({ to: "Savings", amountCents: 8412 });
      await expect(
        withGrant(open(raw.id), () => connector.act!(draft, context("act_1", trialId))),
      ).rejects.toThrow(NoGrant);
      await expect(
        withGrant(open(raw.id), () => connector.cancel!("ext_1", context("act_1", trialId))),
      ).rejects.toThrow(NoGrant);
      expect(calls.act).toHaveLength(0);
      expect(calls.cancel).toHaveLength(0);
    }
    // A twin calls nobody, so it's theirs inside its grant.
    const theirs = connectorById("fake_twin")!;
    const draft = theirs.prefill!({ to: "Savings", amountCents: 8412 });
    await expect(
      withGrant(open("fake_twin"), () => theirs.act!(draft, context("act_1", trialId))),
    ).resolves.toMatchObject({ externalRef: "ext_act_1" });
    expect(twin.calls.act).toHaveLength(1);
  });

  describe("in the source", () => {
    const GATE = "src/lib/connectors/gate.ts";
    const PIPELINE = "src/lib/connectors/pipeline.ts";
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
      });
    // The app's code, tests aside, each file with its comments blanked: a mention in a comment is
    // neither a use of the lock nor a call that opens it.
    const SOURCE = files("src")
      .filter((path) => /\.(tsx?|mjs)$/.test(path) && !/\.test\.tsx?$/.test(path))
      .filter((path) => !path.startsWith("src/generated/"))
      .map((path) => ({ path, code: splitCode(readFileSync(path, "utf8")).code }));
    const codeOf = (path: string) => SOURCE.find((file) => file.path === path)!.code;
    // Whether a module specifier in `from` is the lock's own file.
    const isGate = (from: string, specifier: string) => {
      const target = specifier.replace(/\.(?:[cm]?[jt]s)$/, "");
      const path = target.startsWith("@/")
        ? join("src", target.slice(2))
        : target.startsWith(".")
          ? join(dirname(from), target)
          : target;
      return path === GATE.replace(/\.ts$/, "");
    };

    it("reads the app's code", () => {
      expect(SOURCE.length).toBeGreaterThan(1000);
      expect(SOURCE.map((file) => file.path)).toEqual(expect.arrayContaining([GATE, PIPELINE]));
    });

    it("is named by the lock and the pipeline, and by no third file", () => {
      const users = SOURCE.filter(({ code }) => /\bwithGrant\b/.test(code)).map(({ path }) => path);
      expect(users.sort()).toEqual([GATE, PIPELINE]);
    });

    it("keeps its storage to itself: only withGrant opens a grant", () => {
      const gate = codeOf(GATE);
      expect(gate.match(/\bnew AsyncLocalStorage\b/g)).toHaveLength(1);
      expect(gate).toMatch(/^const grants = new AsyncLocalStorage<Grant>\(\);$/m);
      // Read in two places, opened in one, and never handed out or entered another way.
      expect([...new Set(gate.match(/\bgrants\b(?:\.\w+)?/g))].sort()).toEqual([
        "grants",
        "grants.getStore",
        "grants.run",
      ]);
      expect(gate.match(/\bgrants\.run\(/g)).toHaveLength(1);
      expect(gate.match(/\bgrants\b(?!\.)/g)).toHaveLength(1);
      // Named once in the lock's own file, where it is defined: never called there, handed on
      // under another name, or put on an object.
      expect(gate.match(/\bwithGrant\b/g)).toHaveLength(1);
      expect(gate).toMatch(
        /^export const withGrant = <T>\(grant: Grant, run: \(\) => Promise<T>\): Promise<T> =>\s+grants\.run\(grant, run\);$/m,
      );
    });

    // At b4adeb942 this test passed even if the pipeline never called withGrant: it proved only
    // that no third file did.
    it("is opened by the pipeline: around the adapter's act and its cancel at the partner, and nowhere else", () => {
      const pipeline = codeOf(PIPELINE);
      // The lock's own withGrant, not a namesake: imported from the lock, and named only there and
      // in its two calls, so it's neither redefined nor handed on.
      expect(pipeline).toMatch(/^import \{[^}]*\bwithGrant\b[^}]*\} from "\.\/gate";$/m);
      expect(pipeline.match(/\bwithGrant\b/g)).toHaveLength(3);
      // Each call runs the adapter's own method, for a grant naming the adapter, the move, the
      // person and who proposed it.
      expect(pipeline).toMatch(/\bconst act = connector\.act!;/);
      expect(pipeline).toMatch(/\bawait withGrant\(grant, \(\) => act\(draft, context\)\);/);
      expect(pipeline).toMatch(/\bconst cancelAtPartner = connector\.cancel;/);
      expect(pipeline).toMatch(
        /\bawait withGrant\(grant, \(\) => cancelAtPartner\(externalRef, context\)\);/,
      );
      expect(
        pipeline.match(
          /\bconst grant = \{ connectorId: connector\.id, actionId, userId, aiGrantId: grantId \};/g,
        ),
      ).toHaveLength(2);
    });

    it("can't be reached round its name: the lock's file is imported by name only", () => {
      const importers: string[] = [];
      for (const { path, code } of SOURCE) {
        const mentions = [...code.matchAll(/["'`]([^"'`\n]+)["'`]/g)].filter((m) =>
          isGate(path, m[1]!),
        );
        if (mentions.length === 0) continue;
        importers.push(path);
        // No `import * as`, default import, re-export, require() or import(): each mention of the
        // file is one plain `import { names } from`.
        const named = [
          ...code.matchAll(/^import (?:type )?\{[^}]*\} from ["']([^"'\n]+)["'];$/gm),
        ].filter((m) => isGate(path, m[1]!));
        expect(named.length, path).toBe(mentions.length);
      }
      expect(importers).toEqual(
        expect.arrayContaining([PIPELINE, "src/lib/connectors/registry.ts"]),
      );
    });
  });
});

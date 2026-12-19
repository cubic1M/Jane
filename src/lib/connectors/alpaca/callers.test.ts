import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitCode } from "../../../../.github/scripts/gates/money-switches.mjs";

// Who reaches Alpaca's sandbox adapter (spec step 302), read from the source, tests aside: the
// events cron alone reads the streams and queues stranded moves; the events module alone applies a
// partner's event; nothing registers the adapters or hands out the rail or the brokerage (tests and
// a founder's sandbox run hand them in); the client is made only where it is wrapped. And no
// production host of Alpaca's appears anywhere in src/.

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const ALL = files("src").filter(
  (path) => /\.(tsx?|mjs|json)$/.test(path) && !path.startsWith("src/generated/"),
);
// Code, not comments, and not tests or their fixtures.
const SOURCE = ALL.filter((path) => /\.(tsx?|mjs)$/.test(path))
  .filter((path) => !/\.test\.tsx?$/.test(path) && !path.includes("/__fixtures__/"))
  .map((path) => ({ path, code: splitCode(readFileSync(path, "utf8")).code }));

function reached(from: string, code: string): string[] {
  return [
    ...code.matchAll(/\bfrom\s*["']([^"'\n]+)["']/g),
    ...code.matchAll(/\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]/g),
  ]
    .map((match) => match[1]!.replace(/\.(?:[cm]?[jt]sx?)$/, ""))
    .map((target) =>
      target.startsWith("@/")
        ? join("src", target.slice(2))
        : target.startsWith(".")
          ? join(dirname(from), target)
          : target,
    );
}

// Every file but the one that defines it that names it and imports its module.
const usersOf = (name: string, definedIn: string) =>
  SOURCE.filter(
    ({ path, code }) =>
      path !== definedIn &&
      new RegExp(`\\b${name}\\b`).test(code) &&
      reached(path, code).includes(definedIn.replace(/\.tsx?$/, "")),
  )
    .map(({ path }) => path)
    .sort();

const ALPACA = "src/lib/connectors/alpaca";
const CRON = "src/app/api/cron/alpaca-events/route.ts";

describe("who reaches Alpaca's sandbox adapter", () => {
  it("only the events cron reads the streams and queues stranded moves", () => {
    expect(usersOf("readAlpacaEvents", `${ALPACA}/events.ts`)).toEqual([CRON]);
    expect(usersOf("eventsBlocked", `${ALPACA}/events.ts`)).toEqual([CRON]);
    expect(usersOf("requeueStranded", "src/lib/connectors/requeue.ts")).toEqual([CRON]);
  });

  it("only Alpaca's events module applies an event, through the generic router", () => {
    expect(usersOf("oncePerEvent", "src/lib/connectors/events.ts")).toEqual([
      `${ALPACA}/events.ts`,
    ]);
    expect(usersOf("moveOn", "src/lib/connectors/events.ts")).toEqual([`${ALPACA}/events.ts`]);
  });

  it("nothing registers the adapters or hands out the rail: tests and a founder's run do", () => {
    expect(usersOf("alpacaSandboxAdapters", `${ALPACA}/connector.ts`)).toEqual([]);
    expect(usersOf("alpacaSandboxRail", `${ALPACA}/rail.ts`)).toEqual([]);
    expect(usersOf("alpacaSandboxBrokerage", `${ALPACA}/brokerage.ts`)).toEqual([
      `${ALPACA}/connector.ts`,
    ]);
  });

  it("makes the client only where it is wrapped, and changes the vault only from the adapter's own files", () => {
    expect(usersOf("alpacaSandbox", `${ALPACA}/api.ts`)).toEqual([
      `${ALPACA}/connector.ts`,
      `${ALPACA}/events.ts`,
      "src/lib/connectors/contract/alpaca.ts",
    ]);
    const vault = usersOf("changeVault", `${ALPACA}/vault.ts`);
    expect(vault.every((path) => path.startsWith(`${ALPACA}/`))).toBe(true);
    // The class is never exported: only the wrapped client is.
    const api = readFileSync(`${ALPACA}/api.ts`, "utf8");
    expect(api).toMatch(/^class AlpacaClient \{/m);
    expect(api).not.toMatch(
      /export\s+(default\s+)?class AlpacaClient|export\s*\{[^}]*AlpacaClient/,
    );
  });

  it("has no production host of Alpaca's anywhere in src/, only the sandbox's", () => {
    // Every name ending in alpaca.markets, read as runs of host characters (no backtracking).
    const hostsIn = (paths: string[]) => {
      const hosts = new Set<string>();
      for (const path of paths) {
        for (const [token] of readFileSync(path, "utf8")
          .toLowerCase()
          .matchAll(/[a-z0-9.-]+/g)) {
          if (token.endsWith("alpaca.markets")) hosts.add(token);
        }
      }
      return [...hosts].sort();
    };
    // Outside tests: the sandbox's two hosts (the Broker API's, and the auth host where client
    // credentials get a token), the docs' (comments and the fixtures' notes), the market data feed
    // the paper account reads (src/lib/market/alpaca.ts), and the domain the test guard refuses
    // whole (src/test-setup/no-alpaca.ts). No Trading API, paper or production host.
    expect(hostsIn(ALL.filter((path) => !/\.test\.tsx?$/.test(path)))).toEqual([
      ".alpaca.markets",
      "alpaca.markets",
      "authx.sandbox.alpaca.markets",
      "broker-api.sandbox.alpaca.markets",
      "data.alpaca.markets",
      "docs.alpaca.markets",
    ]);
    // Tests too: no Broker API or auth host but the sandbox's (a test that needs the production
    // one makes it from the sandbox's, as api.test.ts does).
    expect(hostsIn(ALL).filter((host) => /^(?:broker-api|authx)\./.test(host))).toEqual([
      "authx.sandbox.alpaca.markets",
      "broker-api.sandbox.alpaca.markets",
    ]);
  });

  it("sends through guardedFetch alone: the client's one send, and no other fetch in the adapter", () => {
    const api = SOURCE.find(({ path }) => path === `${ALPACA}/api.ts`)!.code;
    expect(api.match(/#send\s*=/g)).toEqual(["#send ="]);
    expect(api).toMatch(/this\.#send = guardedFetch\(send\);/);
    for (const { path, code } of SOURCE.filter(({ path }) => path.startsWith(`${ALPACA}/`))) {
      expect(code, path).not.toMatch(/(?<![\w#.])fetch\s*\(/);
    }
  });
});

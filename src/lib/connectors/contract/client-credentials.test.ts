import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALPACA } from "@/config/connectors";
import { clientCredentials, json, tokenHosts, tokenOf } from "../alpaca/__fixtures__/token-host";
import { withGrant } from "../gate";
import type { FixtureName, Recording } from "./alpaca";
import { formatContract, runContracts } from "./index";

// The contract run (`npm run connectors:contract`) with client credentials, against a stand-in for
// Alpaca's two sandbox hosts (../alpaca/__fixtures__/token-host.ts): a token the auth host refuses
// stops it at once (with a 401 or 403, as a refused key does), the token is never printed or
// recorded, and a setting it doesn't know sends nothing. And where it reads the three values from:
// .env.local, on the founder's own machine.

const inGrant = <T>(connectorId: string, run: () => Promise<T>) =>
  withGrant(
    { connectorId, actionId: "contract-run", userId: "contract-run", aiGrantId: null },
    run,
  );

describe("the contract run with client credentials", () => {
  it("stops at once on a token the auth host refuses, says to check the two keys, and calls no Broker API", async () => {
    const fake = tokenHosts({ token: () => json({ error: "invalid_client" }, 401) });
    const [result] = await runContracts(clientCredentials(), { send: fake.send, inGrant });
    expect(result).toMatchObject({ reachable: false, note: "HTTP 401: check the two keys" });
    expect(fake.tokenRequests()).toHaveLength(1);
    expect(fake.brokerCalls()).toEqual([]);
  });

  it("stops at once on any other refusal of a token too, with its status, and asks for no more", async () => {
    for (const status of [400, 429, 503]) {
      const fake = tokenHosts({ token: () => json({ error: "Alpaca's own words" }, status) });
      const [result] = await runContracts(clientCredentials(), { send: fake.send, inGrant });
      expect(result, String(status)).toMatchObject({
        reachable: false,
        checks: [`tiers read: no (HTTP ${status})`],
        note: `HTTP ${status} from the auth host: no token`,
      });
      expect(fake.tokenRequests(), String(status)).toHaveLength(1);
      expect(fake.brokerCalls(), String(status)).toEqual([]);
      expect(formatContract(result!)).not.toContain("own words");
    }
  });

  it("still says to check the two keys when the Broker API refuses a token the auth host gave", async () => {
    for (const status of [401, 403]) {
      const fake = tokenHosts({ broker: () => json({ code: status * 100_000 + 10_000 }, status) });
      const [result] = await runContracts(clientCredentials(), { send: fake.send, inGrant });
      expect(result, String(status)).toMatchObject({
        reachable: false,
        note: `HTTP ${status}: check the two keys`,
      });
      // A 401 gets one new token and one retry; a 403 neither.
      expect(fake.tokenRequests()).toHaveLength(status === 401 ? 2 : 1);
      expect(fake.brokerCalls()).toHaveLength(status === 401 ? 2 : 1);
    }
  });

  it("goes on after a 401 the client got past with a new token, since the read worked", async () => {
    const fake = tokenHosts({
      broker: (call) =>
        call.authorization === `Bearer ${tokenOf(1)}`
          ? json({ code: 40110000 }, 401)
          : call.url.endsWith("/v1/cash_interest/apr_tiers")
            ? json({ apr_tiers: [{ name: "gold", is_default: false }] })
            : json({ code: 42210000 }, 422),
    });
    const [result] = await runContracts(clientCredentials(), { send: fake.send, inGrant });
    expect(result).toMatchObject({ reachable: true, parsed: true, note: "" });
    expect(result!.checks).toEqual([
      "tiers exist: yes",
      "account opened: no (HTTP 422)",
      "account with a true disclosure opened: no (HTTP 422)",
    ]);
    expect(fake.tokenRequests()).toHaveLength(2);
  });

  it("runs on one token for all its calls, and prints and records neither the token nor the secret", async () => {
    const env = clientCredentials();
    const fake = tokenHosts({
      broker: (call) =>
        call.url.endsWith("/v1/cash_interest/apr_tiers")
          ? json({ apr_tiers: [{ name: "gold", is_default: false }] })
          : json({ code: 42210000, message: "Alpaca's own words" }, 422),
    });
    const recorded = new Map<FixtureName, Recording>();
    const [result] = await runContracts(env, {
      send: fake.send,
      inGrant,
      record: (name, recording) => {
        recorded.set(name, recording);
      },
    });
    expect(result).toMatchObject({ reachable: true, parsed: true });
    expect(result!.checks).toEqual([
      "tiers exist: yes",
      "account opened: no (HTTP 422)",
      "account with a true disclosure opened: no (HTTP 422)",
    ]);
    expect(fake.tokenRequests()).toHaveLength(1);
    expect(
      fake
        .brokerCalls()
        .map((call) => `${call.method} ${new URL(call.url).pathname} ${call.authorization}`),
    ).toEqual([
      `GET /v1/cash_interest/apr_tiers Bearer ${tokenOf(1)}`,
      `POST /v1/accounts Bearer ${tokenOf(1)}`,
      `POST /v1/accounts Bearer ${tokenOf(1)}`,
    ]);
    // The tiers' answer is what was recorded, never the token host's.
    expect([...recorded.entries()]).toEqual([
      ["apr-tiers", { response: { apr_tiers: [{ name: "gold", is_default: false }] } }],
    ]);
    const kept = JSON.stringify([...recorded.values()]);
    const printed = formatContract(result!);
    for (const value of [tokenOf(1), env[ALPACA.secretEnv]!, env[ALPACA.keyEnv]!]) {
      expect(kept).not.toContain(value);
      expect(printed).not.toContain(value);
    }
  });

  it("sends nothing for a setting it doesn't know, and says which", async () => {
    const fake = tokenHosts();
    const env = clientCredentials({ [ALPACA.authEnv]: "basic" });
    const [result] = await runContracts(env, { send: fake.send, inGrant });
    expect(result).toMatchObject({
      reachable: null,
      note: 'ALPACA_BROKER_AUTH is neither empty nor "legacy": nothing was sent',
    });
    expect(fake.sent).toEqual([]);
  });
});

describe("where the contract run reads the values", () => {
  it("reads .env.local last, so a value there wins over .env, even an empty one copied from .env.example", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };
    const files = [...scripts["connectors:contract"]!.matchAll(/--env-file-if-exists=(\S+)/g)].map(
      (match) => match[1],
    );
    expect(files).toEqual([".env", ".env.local"]);
    // .env.example lists all three with no value, so a copy of it holds empty ones.
    const example = readFileSync(".env.example", "utf8");
    for (const name of [ALPACA.keyEnv, ALPACA.secretEnv, ALPACA.authEnv]) {
      expect(example).toMatch(new RegExp(`^${name}=""$`, "m"));
    }
  });
});

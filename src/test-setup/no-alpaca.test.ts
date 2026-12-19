import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALPACA } from "@/config/connectors";
import { alpacaSandbox } from "@/lib/connectors/alpaca/api";
import { AlpacaCallInTest, contractRun, isAlpacaHost } from "./no-alpaca";

// Spec step 302: no test reaches Alpaca's host. ./no-alpaca.ts runs before every test file and
// fails any request to one of Alpaca's hosts, so a passing suite is one that made none. These
// tests prove the guard is on for every file and that the adapter's own requests hit it.

const calls = () => (globalThis as { __alpacaCallsInTests?: number }).__alpacaCallsInTests;

describe.skipIf(contractRun(process.env))("zero Alpaca calls in the test suite", () => {
  it("runs the guard before every test file, after the Anthropic one", () => {
    const config = readFileSync("vitest.config.mts", "utf8");
    expect(config).toMatch(
      /setupFiles:\s*\[\s*"src\/test-setup\/no-anthropic\.ts",\s*"src\/test-setup\/no-alpaca\.ts"/,
    );
    // Set by the guard when this file started; the other tests here may have counted since, in
    // whatever order they ran.
    expect(calls()).toBeTypeOf("number");
  });

  it("fails a direct request to any of Alpaca's hosts and counts it", async () => {
    const before = calls() ?? 0;
    for (const url of [
      `${ALPACA.sandbox}/v1/accounts`,
      "https://BROKER-API.SANDBOX.ALPACA.MARKETS/v1/accounts",
      "https://data.alpaca.markets/v2/stocks/bars",
      "https://alpaca.markets/",
    ]) {
      await expect(fetch(url, { method: "POST" }), url).rejects.toThrow(AlpacaCallInTest);
    }
    expect(calls()).toBe(before + 4);
  });

  it("fails a request the adapter's client makes, even with keys set", async () => {
    const before = calls() ?? 0;
    const alpaca = alpacaSandbox("alpaca_sandbox", {
      env: { ALPACA_BROKER_KEY_ID: "test-only", ALPACA_BROKER_SECRET_KEY: "test-only" },
    });
    // A read, so no grant is needed to get as far as the network.
    await expect(alpaca.aprTiers()).rejects.toThrow(AlpacaCallInTest);
    expect(calls()).toBe(before + 1);
  });

  it("tells Alpaca's hosts from the rest", () => {
    for (const host of [
      "alpaca.markets",
      "broker-api.sandbox.alpaca.markets",
      "x.alpaca.markets.",
    ]) {
      expect(isAlpacaHost(host), host).toBe(true);
    }
    for (const host of [
      "alpaca.marketsx.com",
      "notalpaca.markets",
      "example.com",
      "alpaca.market",
    ]) {
      expect(isAlpacaHost(host), host).toBe(false);
    }
  });

  it("is off only for the contract run, and never under CI", () => {
    expect(contractRun({ CONNECTOR_CONTRACT: "1" })).toBe(true);
    expect(contractRun({ CONNECTOR_CONTRACT: "1", CI: "true" })).toBe(false);
    expect(contractRun({ CONNECTOR_CONTRACT: "1", CI: "1" })).toBe(false);
    expect(contractRun({})).toBe(false);
    expect(contractRun({ CONNECTOR_CONTRACT: "true" })).toBe(false);
  });
});

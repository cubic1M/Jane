// Runs before every test file (vitest.config.mts, setupFiles), after ./no-anthropic.ts. No test
// reaches Alpaca (spec step 302): the sandbox adapter, its contract checks and the events cron are
// tested on recordings shaped from Alpaca's documented examples, with a stand-in for the network.
// A request to any of Alpaca's hosts from a test (its Broker API, sandbox or not, its market data,
// anything under alpaca.markets) fails here and is counted, so a test that reaches it fails instead
// of calling. The one run that reaches Alpaca's sandbox is the contract run a founder starts by hand
// (npm run connectors:contract: CONNECTOR_CONTRACT=1), never under CI.

export class AlpacaCallInTest extends Error {}

type Guarded = typeof globalThis & { __alpacaCallsInTests?: number };

export const isAlpacaHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "alpaca.markets" || host.endsWith(".alpaca.markets");
};

export const contractRun = (env: Record<string, string | undefined>): boolean =>
  env.CONNECTOR_CONTRACT === "1" && !env.CI;

function hostnameOf(input: Parameters<typeof fetch>[0]): string | null {
  try {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

if (!contractRun(process.env)) {
  const g = globalThis as Guarded;
  g.__alpacaCallsInTests = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const host = hostnameOf(input);
    if (host && isAlpacaHost(host)) {
      g.__alpacaCallsInTests = (g.__alpacaCallsInTests ?? 0) + 1;
      // The host only: never the path, a header or a body.
      throw new AlpacaCallInTest(`A test tried to call Alpaca (${host}).`);
    }
    return real(input, init);
  }) as typeof fetch;
}

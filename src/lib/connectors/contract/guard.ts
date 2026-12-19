import { ALPACA } from "@/config/connectors";

// The one way Alpaca's sandbox adapter reaches the network, and the contract run with it
// (`npm run connectors:contract`): guardedFetch refuses any origin but Alpaca's two sandbox hosts
// before the request leaves. The Broker API's sandbox host, and its sandbox auth host, where client
// credentials are traded for a token. No production host is on the list, or anywhere in the code.
// Restored from b4adeb942 (Lean cut 8, #2473) by the founders' decision of 2026-12-18, cut to
// Alpaca: the other vendors it listed are gone.
export const CONTRACT_HOSTS = [ALPACA.sandbox, ALPACA.authSandbox] as const;

export class HostRefused extends Error {
  constructor(readonly host: string) {
    super(`Not a test host: ${host}`);
    this.name = "HostRefused";
  }
}

// `send` is read when a request is made, not when the guard is built, so a fetch swapped in later
// (a test's) is the one used.
export function guardedFetch(send?: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (!(CONTRACT_HOSTS as readonly string[]).includes(url.origin)) {
      throw new HostRefused(url.origin);
    }
    return (send ?? fetch)(input, init);
  }) as typeof fetch;
}

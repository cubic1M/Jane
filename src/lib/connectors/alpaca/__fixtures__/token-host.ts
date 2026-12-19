import { ALPACA } from "@/config/connectors";

// Alpaca's two sandbox hosts as a stand-in, for the tests of client credentials: the auth host,
// which trades a client ID and a client secret for a token (Authentication, read 2026-12-19), and
// the Broker API. Every pair and token here is made up, and no request leaves the test: the
// stand-in answers through the client's own host guard (../../contract/guard.ts), while
// src/test-setup/no-alpaca.ts fails any real request.

export const TOKEN_URL = `${ALPACA.authSandbox}/v1/oauth2/token`;

// The nth token the stand-in gives.
export const tokenOf = (n: number) => `test-token-${n}-not-alpacas`;

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// Alpaca's token answer, as Authentication shows it, with the nth token.
export const issued = (n: number, expiresIn: unknown = 899) =>
  json({ access_token: tokenOf(n), expires_in: expiresIn, token_type: "Bearer" });

// A pair of its own for each test, since the client keeps a pair's token as long as its module
// lives. The ID has a client ID's shape: 20 to 32 of A-Z and 0-9.
let pairs = 0;
export function clientCredentials(extra: Record<string, string> = {}): Record<string, string> {
  pairs += 1;
  return {
    [ALPACA.keyEnv]: `TESTCLIENT${String(pairs).padStart(10, "0")}`,
    [ALPACA.secretEnv]: `test-client-secret-${pairs}-not-alpacas`,
    ...extra,
  };
}

export type Sent = {
  url: string;
  method: string;
  authorization: string | null;
  contentType: string | null;
  idempotencyKey: string | null;
  body: string | null;
  // Whether a redirect is followed, and whether a signal can end the request if no answer comes.
  redirect: RequestRedirect | null;
  limited: boolean;
};

// The auth host answers its nth token request with `token(n)` (token n, for 899 seconds, unless a
// test says otherwise), and the Broker API with `broker` (one sweep tier, unless a test says
// otherwise). Every request is recorded, and one to any other host fails.
export function tokenHosts({
  token = (n: number) => issued(n),
  broker = () => json({ apr_tiers: [{ name: "gold", is_default: false }] }),
}: {
  token?: (n: number) => Response | Promise<Response>;
  broker?: (sent: Sent) => Response | Promise<Response>;
} = {}) {
  const sent: Sent[] = [];
  let tokens = 0;
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Sent = {
      url: String(input),
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
      contentType: headers.get("content-type"),
      idempotencyKey: headers.get("idempotency-key"),
      body: typeof init?.body === "string" ? init.body : null,
      redirect: init?.redirect ?? null,
      limited: init?.signal instanceof AbortSignal,
    };
    sent.push(call);
    if (call.url === TOKEN_URL) return token((tokens += 1));
    if (call.url.startsWith(`${ALPACA.sandbox}/`)) return broker(call);
    throw new Error("The stand-in is Alpaca's two sandbox hosts only");
  }) as typeof fetch;
  return {
    send,
    sent,
    tokenRequests: () => sent.filter((call) => call.url === TOKEN_URL),
    brokerCalls: () => sent.filter((call) => call.url.startsWith(`${ALPACA.sandbox}/`)),
  };
}

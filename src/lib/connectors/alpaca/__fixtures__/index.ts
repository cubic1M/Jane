import { readFileSync, readdirSync } from "node:fs";
import { ALPACA } from "@/config/connectors";
import type { FixtureName } from "../../contract/alpaca";

// Alpaca's answers for the tests, from the JSON files beside this one: shaped from Alpaca's
// documented examples until a founder's recorded run replaces them (each file's `about` says which),
// and a stand-in for the network that answers with them. No test reaches Alpaca
// (src/test-setup/no-alpaca.ts): every request goes to the stand-in, through the adapter's own host
// guard, so a request to any host but the sandbox's fails as it would for real.

const DIR = new URL(".", import.meta.url);

export type FixtureFile = { about: string; response?: unknown; events?: Record<string, unknown>[] };

export const fixtureFiles = (): string[] =>
  readdirSync(DIR).filter((name) => name.endsWith(".json"));

export const fixtureFile = (name: string): FixtureFile =>
  JSON.parse(readFileSync(new URL(name.endsWith(".json") ? name : `${name}.json`, DIR), "utf8"));

// A fixture's answer, as a fresh copy a test may change.
export const answer = <T = Record<string, unknown>>(name: FixtureName): T =>
  structuredClone(fixtureFile(name).response) as T;

export const eventsOf = (name: FixtureName): Record<string, unknown>[] =>
  structuredClone(fixtureFile(name).events ?? []);

// Dummy keys: never Alpaca's, and never sent anywhere but the stand-in. Sent as legacy keys (HTTP
// Basic auth), since the stand-in plays the Broker API's host alone; client credentials and their
// token have a stand-in of their own (./token-host.ts).
export const TEST_KEYS = {
  [ALPACA.keyEnv]: "test-key-id-not-alpacas",
  [ALPACA.secretEnv]: "test-secret-not-alpacas",
  [ALPACA.authEnv]: "legacy",
};

// --- The stand-in -----------------------------------------------------------------------------

export type Call = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  idempotencyKey: string | null;
  // Whether Basic auth was sent; never the header itself.
  basicAuth: boolean;
  accept: string | null;
};

export type Answer = {
  status?: number;
  json?: unknown;
  // A stream's body, for the event streams.
  stream?: ReadableStream<Uint8Array>;
  headers?: Record<string, string>;
};

type Route = Answer | ((call: Call) => Answer);

// "METHOD /path": a segment ":name" matches any one segment.
function matches(pattern: string, method: string, path: string): boolean {
  const [want, route] = pattern.split(" ");
  if (want !== method || !route) return false;
  const a = route.split("/");
  const b = path.split("/");
  return a.length === b.length && a.every((part, i) => part.startsWith(":") || part === b[i]);
}

// The stand-in for Alpaca's sandbox: each request is matched to a route, recorded and answered.
// One with no route is a 404 with Alpaca's error shape.
export function fakeAlpaca(routes: Record<string, Route>) {
  const calls: Call[] = [];
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.origin !== ALPACA.sandbox) throw new Error(`The stand-in is Alpaca's sandbox only`);
    const headers = new Headers(init?.headers);
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      idempotencyKey: headers.get("idempotency-key"),
      basicAuth: (headers.get("authorization") ?? "").startsWith("Basic "),
      accept: headers.get("accept"),
    };
    calls.push(call);
    const key = Object.keys(routes).find((pattern) => matches(pattern, call.method, call.path));
    const route = key ? routes[key]! : { status: 404, json: { code: 40410000, message: "x" } };
    const found = typeof route === "function" ? route(call) : route;
    if (found.stream) {
      return new Response(found.stream, {
        status: found.status ?? 200,
        headers: { "content-type": "text/event-stream", ...found.headers },
      });
    }
    return new Response(found.json === undefined ? null : JSON.stringify(found.json), {
      status: found.status ?? 200,
      headers: { "content-type": "application/json", ...found.headers },
    });
  }) as typeof fetch;
  return { send, calls };
}

// --- Event streams --------------------------------------------------------------------------------

const encoder = new TextEncoder();

// Server-Sent Events as Alpaca's pages show them: `data: {…}` and a blank line for each event.
export const sse = (events: readonly unknown[], extra: { before?: string; after?: string } = {}) =>
  `${extra.before ?? ""}${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}${
    extra.after ?? ""
  }`;

// A stream that sends `text` cut into pieces of `size` characters and then ends.
export function endedStream(text: string, size = 7): ReadableStream<Uint8Array> {
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
  return new ReadableStream({
    pull(controller) {
      const next = pieces.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(encoder.encode(next));
    },
  });
}

// A stream that sends `text` and then never ends, as Alpaca's don't: once the reader has read all
// of it and asks for more, `drained` runs (a test aborts its deadline there, so no test waits on a
// clock), and the stream stays open until the reader closes it.
export function openStream(
  text: string,
  drained: () => void,
): ReadableStream<Uint8Array> & { state: { cancelled: boolean } } {
  let sent = false;
  const state = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode(text));
          return;
        }
        drained();
        return new Promise<void>(() => undefined);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return Object.assign(stream, { state });
}

// A documented example with the ids a test's flow uses swapped in.
export const withIds = <T extends Record<string, unknown>>(example: T, ids: Partial<T>): T => ({
  ...example,
  ...ids,
});

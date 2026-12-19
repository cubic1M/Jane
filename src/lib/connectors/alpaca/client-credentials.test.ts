import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALPACA, ALPACA_ADAPTERS, ALPACA_TOKEN_MARGIN_SECONDS } from "@/config/connectors";
import { CONTRACT_HOSTS, HostRefused, guardedFetch } from "../contract/guard";
import { NoGrant, withGrant } from "../gate";
import {
  TOKEN_URL,
  clientCredentials,
  issued,
  json,
  tokenHosts,
  tokenOf,
} from "./__fixtures__/token-host";
import { AlpacaError, alpacaAuth, alpacaSandbox, orderBody, transferBody, unanswered } from "./api";
import { alpacaKeysSet } from "./events";

// How Alpaca's sandbox client signs in (spec step 302; Authentication, read 2026-12-19): client
// credentials by default, traded at the sandbox auth host for a token it keeps per pair and shares,
// or legacy keys as HTTP Basic auth when ALPACA_BROKER_AUTH says "legacy". The secret and the token
// are never in a URL, an error or the console, and nothing leaves for any host but the two sandbox
// ones. A stand-in answers for both hosts (./__fixtures__/token-host.ts).

// Every request the client makes, seen as it enters the guard (as guarded-send.test.ts watches it).
const guard = vi.hoisted(() => ({ through: [] as string[] }));
vi.mock("../contract/guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../contract/guard")>();
  return {
    ...actual,
    guardedFetch: (send?: typeof fetch) => {
      const guarded = actual.guardedFetch(send);
      return (async (input: RequestInfo | URL, init?: RequestInit) => {
        guard.through.push(String(input));
        return guarded(input, init);
      }) as typeof fetch;
    },
  };
});

const ACCOUNT = "b9b19618-22dd-4e80-8432-fc9e1ba0b27d";
const BANK = "c9b420e0-ae4e-4f39-bcbf-649b407c2129";
const TRANSFER = "750d8323-19f6-47d5-8e9a-a34ed4a6f2d2";
const TIERS_URL = `${ALPACA.sandbox}/v1/cash_interest/apr_tiers`;
const GOLD = [{ name: "gold", isDefault: false }];
const bearer = (n: number) => `Bearer ${tokenOf(n)}`;
const refused401 = () => json({ code: 40110000, message: "request is not authorized" }, 401);

const inGrant = <T>(connectorId: string, run: () => Promise<T>) =>
  withGrant({ connectorId, actionId: "move-1", userId: "sample-person", aiGrantId: null }, run);

const funding = (env: Record<string, string>, send: typeof fetch) =>
  alpacaSandbox(ALPACA_ADAPTERS.funding, { env, send });

// No test here writes to the console: not the secret, not a token, not anything.
const CONSOLE = ["log", "info", "warn", "error", "debug"] as const;
beforeEach(() => {
  guard.through = [];
  for (const name of CONSOLE) vi.spyOn(console, name);
});
afterEach(() => {
  for (const name of CONSOLE) expect(vi.mocked(console[name]), name).not.toHaveBeenCalled();
  vi.useRealTimers();
});

describe("which way the two values are sent", () => {
  it("as client credentials unless ALPACA_BROKER_AUTH says legacy; any other setting is refused", () => {
    for (const value of [undefined, "", "  "]) {
      expect(alpacaAuth({ [ALPACA.authEnv]: value }), String(value)).toBe("client_credentials");
    }
    for (const value of ["legacy", " Legacy ", "LEGACY"]) {
      expect(alpacaAuth({ [ALPACA.authEnv]: value }), value).toBe("legacy");
    }
    for (const value of ["basic", "bearer", "oauth", "client_credentials", "1", "true"]) {
      expect(alpacaAuth({ [ALPACA.authEnv]: value }), value).toBeNull();
    }
  });

  it("sends nothing, not even a token request, for another setting or a value missing", async () => {
    const one = clientCredentials();
    for (const env of [
      clientCredentials({ [ALPACA.authEnv]: "basic" }),
      clientCredentials({ [ALPACA.authEnv]: "client_credentials" }),
      { [ALPACA.keyEnv]: one[ALPACA.keyEnv]! },
      { [ALPACA.secretEnv]: one[ALPACA.secretEnv]! },
      { ...one, [ALPACA.secretEnv]: "  " },
    ]) {
      const fake = tokenHosts();
      await expect(funding(env, fake.send).aprTiers()).rejects.toMatchObject({
        status: null,
        code: "NOT_CONFIGURED",
      });
      expect(fake.sent).toEqual([]);
    }
  });

  it("sends legacy keys as HTTP Basic auth to the Broker API alone, with no token and no retry on a 401", async () => {
    const env = clientCredentials({ [ALPACA.authEnv]: "legacy" });
    let calls = 0;
    const fake = tokenHosts({
      broker: () => ((calls += 1) === 1 ? json({ apr_tiers: [{ name: "gold" }] }) : refused401()),
    });
    const alpaca = funding(env, fake.send);
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    await expect(alpaca.aprTiers()).rejects.toMatchObject({ status: 401, code: "REFUSED" });
    const basic = Buffer.from(`${env[ALPACA.keyEnv]}:${env[ALPACA.secretEnv]}`).toString("base64");
    expect(fake.tokenRequests()).toEqual([]);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([
      `Basic ${basic}`,
      `Basic ${basic}`,
    ]);
  });

  it("is read by the events cron's gate as the client reads it: a setting it refuses counts as not set", () => {
    const env = clientCredentials();
    expect(alpacaKeysSet(env)).toBe(true);
    expect(alpacaKeysSet({ ...env, [ALPACA.authEnv]: " Legacy " })).toBe(true);
    for (const value of ["client_credentials", "basic"]) {
      expect(alpacaKeysSet({ ...env, [ALPACA.authEnv]: value }), value).toBe(false);
    }
  });
});

describe("client credentials", () => {
  it("are traded for a token at the sandbox auth host, the secret in the form body alone, and the call carries the token", async () => {
    const env = clientCredentials();
    const fake = tokenHosts();
    await expect(funding(env, fake.send).aprTiers()).resolves.toEqual(GOLD);
    const [asked, call] = fake.sent;
    expect(fake.sent).toHaveLength(2);
    expect(asked).toMatchObject({
      url: TOKEN_URL,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      // client_secret_post: Alpaca takes the secret in the body, never in a header.
      authorization: null,
    });
    expect(Object.fromEntries(new URLSearchParams(asked!.body!))).toEqual({
      grant_type: "client_credentials",
      client_id: env[ALPACA.keyEnv],
      client_secret: env[ALPACA.secretEnv],
    });
    expect(new URL(asked!.url).search).toBe("");
    expect(call).toMatchObject({ url: TIERS_URL, method: "GET", authorization: bearer(1) });
    // The secret went in that body and nowhere else: no URL, no header, no Basic auth.
    const secret = env[ALPACA.secretEnv]!;
    for (const sent of fake.sent) {
      expect(sent.url).not.toContain(secret);
      expect(sent.authorization ?? "").not.toMatch(new RegExp(`${secret}|^Basic `));
    }
    expect(call!.body).toBeNull();
  });

  it("ask for the token with no redirect followed and a time limit of its own, since that request carries the secret", async () => {
    const fake = tokenHosts();
    await funding(clientCredentials(), fake.send).aprTiers();
    // The guard checks the first URL alone: a redirect would carry the form body, secret and all,
    // to a host it never saw. And calls that share the request can't end it with their own
    // signals, so it has its own.
    expect(fake.tokenRequests()).toEqual([
      expect.objectContaining({ url: TOKEN_URL, redirect: "error", limited: true }),
    ]);
  });

  it("go through the guard, token request and all, in the order they are sent", async () => {
    const fake = tokenHosts();
    await funding(clientCredentials(), fake.send).aprTiers();
    expect(guard.through).toEqual([TOKEN_URL, TIERS_URL]);
    expect(fake.sent.map((sent) => sent.url)).toEqual(guard.through);
  });

  it("reach the sandbox hosts alone: the production auth host is refused before a request leaves", async () => {
    let sent = 0;
    const guarded = guardedFetch((async () => {
      sent += 1;
      return new Response(null);
    }) as typeof fetch);
    await guarded(TOKEN_URL, { method: "POST" });
    // Alpaca's production hosts, made here rather than written: they are in no file under src/.
    const productionAuth = ALPACA.authSandbox.replaceAll(".sandbox.", ".");
    const productionBroker = ALPACA.sandbox.replaceAll(".sandbox.", ".");
    for (const url of [
      `${productionAuth}/v1/oauth2/token`,
      `${productionBroker}/v1/accounts`,
      `${ALPACA.authSandbox}.example.com/v1/oauth2/token`,
      "https://example.com/v1/oauth2/token",
    ]) {
      await expect(guarded(url, { method: "POST" }), url).rejects.toBeInstanceOf(HostRefused);
    }
    expect(sent).toBe(1);
    expect(CONTRACT_HOSTS).toEqual([ALPACA.sandbox, ALPACA.authSandbox]);
  });
});

describe("the token", () => {
  it("is asked for once and used for every call after, by each adapter's client with the same pair", async () => {
    const env = clientCredentials();
    const fake = tokenHosts();
    const account = alpacaSandbox(ALPACA_ADAPTERS.account, { env, send: fake.send });
    await funding(env, fake.send).aprTiers();
    await funding(env, fake.send).aprTiers();
    await account.aprTiers();
    expect(fake.tokenRequests()).toHaveLength(1);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([
      bearer(1),
      bearer(1),
      bearer(1),
    ]);
  });

  it("is one request for calls made at once while none is kept", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const fake = tokenHosts({
      token: async (n) => {
        await held;
        return issued(n);
      },
    });
    const alpaca = funding(clientCredentials(), fake.send);
    const calls = [alpaca.aprTiers(), alpaca.aprTiers(), alpaca.aprTiers()];
    await vi.waitFor(() => expect(fake.tokenRequests()).toHaveLength(1));
    answer();
    await expect(Promise.all(calls)).resolves.toEqual([GOLD, GOLD, GOLD]);
    expect(fake.tokenRequests()).toHaveLength(1);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([
      bearer(1),
      bearer(1),
      bearer(1),
    ]);
  });

  it("is kept per pair: another client ID or another secret gets a token of its own", async () => {
    const one = clientCredentials();
    const otherSecret: Record<string, string> = {
      ...one,
      [ALPACA.secretEnv]: `${one[ALPACA.secretEnv]}-rotated`,
    };
    const otherId: Record<string, string> = { ...one, [ALPACA.keyEnv]: "TESTCLIENTOTHER00000" };
    const fake = tokenHosts();
    for (const env of [one, otherSecret, otherId, one, otherSecret, otherId]) {
      await funding(env, fake.send).aprTiers();
    }
    expect(
      fake.tokenRequests().map((asked) => {
        const form = new URLSearchParams(asked.body!);
        return [form.get("client_id"), form.get("client_secret")];
      }),
    ).toEqual(
      [one, otherSecret, otherId].map((env) => [env[ALPACA.keyEnv], env[ALPACA.secretEnv]]),
    );
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual(
      [1, 2, 3, 1, 2, 3].map(bearer),
    );
  });

  it("is used until a minute before it runs out, counted from when it was asked for, then asked for again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const asked = new Date("2026-12-19T10:00:00.000Z").getTime();
    vi.setSystemTime(asked);
    const fake = tokenHosts();
    const alpaca = funding(clientCredentials(), fake.send);
    await alpaca.aprTiers();
    const renew = asked + (899 - ALPACA_TOKEN_MARGIN_SECONDS) * 1000;
    vi.setSystemTime(renew - 1);
    await alpaca.aprTiers();
    expect(fake.tokenRequests()).toHaveLength(1);
    vi.setSystemTime(renew);
    await alpaca.aprTiers();
    expect(fake.tokenRequests()).toHaveLength(2);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([1, 1, 2].map(bearer));
  });

  it("is used for half its life when it lasts less than two margins", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const asked = new Date("2026-12-19T10:00:00.000Z").getTime();
    vi.setSystemTime(asked);
    const fake = tokenHosts({ token: (n) => issued(n, 60) });
    const alpaca = funding(clientCredentials(), fake.send);
    await alpaca.aprTiers();
    vi.setSystemTime(asked + 30_000 - 1);
    await alpaca.aprTiers();
    vi.setSystemTime(asked + 30_000);
    await alpaca.aprTiers();
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([1, 1, 2].map(bearer));
  });

  it("is asked for again once on a 401 from the Broker API, the call sent again with it, and kept", async () => {
    const fake = tokenHosts({
      broker: (call) =>
        call.authorization === bearer(1) ? refused401() : json({ apr_tiers: [{ name: "gold" }] }),
    });
    const alpaca = funding(clientCredentials(), fake.send);
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    expect(
      fake.sent.map((sent) => (sent.url === TOKEN_URL ? "token" : sent.authorization)),
    ).toEqual(["token", bearer(1), "token", bearer(2), bearer(2)]);
  });

  it("takes a second 401 as the answer, and a 401 for a token asked for after one: never a token per call", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const asked = new Date("2026-12-19T10:00:00.000Z").getTime();
    vi.setSystemTime(asked);
    const fake = tokenHosts({ broker: refused401 });
    const alpaca = funding(clientCredentials(), fake.send);
    for (let call = 1; call <= 5; call += 1) {
      await expect(alpaca.aprTiers(), `call ${call}`).rejects.toMatchObject({
        status: 401,
        code: "REFUSED",
      });
    }
    // One new token and one retry on the first call. The token got that way is kept and used.
    expect(fake.tokenRequests()).toHaveLength(2);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual(
      [1, 2, 2, 2, 2, 2].map(bearer),
    );
    // Until it is due for renewal: then a new token, one more after its 401, and that one kept.
    vi.setSystemTime(asked + (899 - ALPACA_TOKEN_MARGIN_SECONDS) * 1000);
    for (let call = 1; call <= 3; call += 1) {
      await expect(alpaca.aprTiers()).rejects.toMatchObject({ status: 401, code: "REFUSED" });
    }
    expect(fake.tokenRequests()).toHaveLength(4);
    expect(
      fake
        .brokerCalls()
        .slice(6)
        .map((call) => call.authorization),
    ).toEqual([3, 4, 4, 4].map(bearer));
  });

  it("is asked for at once again when the Broker API refuses one it took before, and the call is sent once more", async () => {
    let revoked = false;
    const fake = tokenHosts({
      broker: (call) =>
        revoked && call.authorization === bearer(1)
          ? refused401()
          : json({ apr_tiers: [{ name: "gold" }] }),
    });
    const alpaca = funding(clientCredentials(), fake.send);
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    revoked = true;
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
    expect(
      fake.sent.map((sent) => (sent.url === TOKEN_URL ? "token" : sent.authorization)),
    ).toEqual(["token", bearer(1), bearer(1), bearer(1), "token", bearer(2), bearer(2)]);
  });

  it("is not asked for per call when one endpoint keeps refusing a token the others take", async () => {
    const fake = tokenHosts({
      broker: (call) =>
        call.url.includes("/events/") ? refused401() : json({ apr_tiers: [{ name: "gold" }] }),
    });
    const alpaca = funding(clientCredentials(), fake.send);
    for (let round = 1; round <= 3; round += 1) {
      await expect(alpaca.aprTiers()).resolves.toEqual(GOLD);
      await expect(
        alpaca.openStream("funding", { day: "2026-12-19" }, AbortSignal.timeout(10_000)),
        `round ${round}`,
      ).rejects.toMatchObject({ status: 401, code: "REFUSED" });
    }
    expect(fake.tokenRequests()).toHaveLength(2);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual(
      [1, 1, 2, 2, 2, 2, 2].map(bearer),
    );
  });

  it("is asked for again by the next call after a token request that failed", async () => {
    for (const { failed, status } of [
      { failed: () => json({ message: "unavailable" }, 503), status: 503 },
      {
        failed: () => {
          throw new TypeError("fetch failed");
        },
        status: null,
      },
    ]) {
      const fake = tokenHosts({ token: (n) => (n === 1 ? failed() : issued(n)) });
      const alpaca = funding(clientCredentials(), fake.send);
      await expect(alpaca.aprTiers()).rejects.toMatchObject({ status, code: "NO_TOKEN" });
      await expect(alpaca.aprTiers(), String(status)).resolves.toEqual(GOLD);
      expect(fake.tokenRequests()).toHaveLength(2);
      expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([bearer(2)]);
    }
  });

  it("is asked for again once for calls refused at once with the same token", async () => {
    const fake = tokenHosts({
      broker: (call) =>
        call.authorization === bearer(1) ? refused401() : json({ apr_tiers: [{ name: "gold" }] }),
    });
    const alpaca = funding(clientCredentials(), fake.send);
    await expect(Promise.all([alpaca.aprTiers(), alpaca.aprTiers()])).resolves.toEqual([
      GOLD,
      GOLD,
    ]);
    expect(fake.tokenRequests()).toHaveLength(2);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([1, 1, 2, 2].map(bearer));
  });

  it("keeps the newer token when a 401 for the old one comes back late", async () => {
    let retried!: () => void;
    const afterRetry = new Promise<void>((resolve) => (retried = resolve));
    let withFirst = 0;
    const fake = tokenHosts({
      broker: async (call) => {
        if (call.authorization !== bearer(1)) {
          retried();
          return json({ apr_tiers: [{ name: "gold" }] });
        }
        // The second call's 401 comes back only once the first call has a new token and is done.
        if ((withFirst += 1) === 2) await afterRetry;
        return refused401();
      },
    });
    const alpaca = funding(clientCredentials(), fake.send);
    await expect(Promise.all([alpaca.aprTiers(), alpaca.aprTiers()])).resolves.toEqual([
      GOLD,
      GOLD,
    ]);
    expect(fake.tokenRequests()).toHaveLength(2);
    expect(fake.brokerCalls().map((call) => call.authorization)).toEqual([1, 1, 2, 2].map(bearer));
  });

  it("sends an acting call again after a 401 as it was: the same body and idempotency key", async () => {
    const fake = tokenHosts({
      broker: (call) =>
        call.authorization === bearer(1)
          ? refused401()
          : json({ id: TRANSFER, status: "QUEUED", amount: "1.00" }),
    });
    const alpaca = funding(clientCredentials(), fake.send);
    const body = transferBody({ relationshipId: BANK, amountCents: 100, direction: "INCOMING" });
    await expect(
      inGrant(ALPACA_ADAPTERS.funding, () => alpaca.releaseTransfer(ACCOUNT, body, "jane_move-1")),
    ).resolves.toEqual({ id: TRANSFER, status: "QUEUED", replayed: false });
    const [first, again] = fake.brokerCalls();
    expect(fake.brokerCalls()).toHaveLength(2);
    expect(again).toEqual({ ...first, authorization: bearer(2) });
    expect(first).toMatchObject({ method: "POST", idempotencyKey: "jane_move-1" });
    expect(JSON.parse(first!.body!)).toEqual(body);
  });

  it("is never asked for before a refusal: no grant, a bad id or a trial person sends nothing", async () => {
    const fake = tokenHosts();
    const alpaca = funding(clientCredentials(), fake.send);
    const body = transferBody({ relationshipId: BANK, amountCents: 100, direction: "INCOMING" });
    await expect(alpaca.releaseTransfer(ACCOUNT, body, "jane_1")).rejects.toThrow(NoGrant);
    await expect(
      inGrant(ALPACA_ADAPTERS.funding, () => alpaca.releaseTransfer("not-an-id", body, "jane_1")),
    ).rejects.toMatchObject({ code: "BAD_ID" });
    await expect(
      withGrant(
        {
          connectorId: ALPACA_ADAPTERS.funding,
          actionId: "move-1",
          userId: "trial_someone",
          aiGrantId: null,
        },
        () => alpaca.releaseTransfer(ACCOUNT, body, "jane_1"),
      ),
    ).rejects.toThrow(NoGrant);
    expect(fake.sent).toEqual([]);
  });
});

describe("what never leaves the client", () => {
  it("a refused token request is NO_TOKEN with its HTTP status, never Alpaca's words, and nothing reaches the Broker API", async () => {
    const fake = tokenHosts({
      token: () =>
        json({ error: "invalid_client", error_description: "Client authentication failed" }, 401),
    });
    const error = await funding(clientCredentials(), fake.send)
      .aprTiers()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AlpacaError);
    expect(error).toMatchObject({ status: 401, code: "NO_TOKEN", partnerCode: null });
    expect((error as Error).message).toBe("Alpaca request failed: NO_TOKEN (HTTP 401)");
    expect(fake.brokerCalls()).toEqual([]);
  });

  it("an answer without a usable Bearer token is NO_TOKEN, and no call is sent with it", async () => {
    const token = tokenOf(1);
    for (const answer of [
      { expires_in: 899, token_type: "Bearer" },
      { access_token: "", expires_in: 899, token_type: "Bearer" },
      { access_token: "two words", expires_in: 899, token_type: "Bearer" },
      { access_token: `${token}\r\nx-other: header`, expires_in: 899, token_type: "Bearer" },
      { access_token: token, expires_in: 899, token_type: "mac" },
      { access_token: token, expires_in: 899 },
      { access_token: token, expires_in: 0, token_type: "Bearer" },
      { access_token: token, expires_in: "899", token_type: "Bearer" },
      { access_token: token, token_type: "Bearer" },
      [],
      null,
    ]) {
      const fake = tokenHosts({ token: () => json(answer) });
      await expect(
        funding(clientCredentials(), fake.send).aprTiers(),
        JSON.stringify(answer),
      ).rejects.toMatchObject({ status: null, code: "NO_TOKEN" });
      expect(fake.brokerCalls()).toEqual([]);
    }
    const notJson = tokenHosts({ token: () => new Response("<html>", { status: 200 }) });
    await expect(funding(clientCredentials(), notJson.send).aprTiers()).rejects.toMatchObject({
      code: "NO_TOKEN",
    });
    // The type in any case: OAuth's token types don't care about case.
    const lower = tokenHosts({
      token: () => json({ access_token: token, expires_in: 899, token_type: "bearer" }),
    });
    await expect(funding(clientCredentials(), lower.send).aprTiers()).resolves.toEqual(GOLD);
  });

  it("no answer from the token host, or a 5xx, is NO_TOKEN; any other failure stays its own", async () => {
    for (const { token, status } of [
      {
        token: () => {
          throw new TypeError("fetch failed");
        },
        status: null,
      },
      {
        token: () => {
          throw new DOMException("The operation timed out.", "TimeoutError");
        },
        status: null,
      },
      { token: () => json({ message: "unavailable" }, 503), status: 503 },
    ]) {
      const fake = tokenHosts({ token });
      await expect(funding(clientCredentials(), fake.send).aprTiers()).rejects.toMatchObject({
        status,
        code: "NO_TOKEN",
      });
      expect(fake.brokerCalls()).toEqual([]);
    }
    // As the test guard's own refusal is (src/test-setup/no-alpaca.ts): never named NO_TOKEN.
    class Refused extends Error {}
    const fake = tokenHosts({
      token: () => {
        throw new Refused("not a network failure");
      },
    });
    await expect(funding(clientCredentials(), fake.send).aprTiers()).rejects.toBeInstanceOf(
      Refused,
    );
  });

  it("a buy that got no token is NO_TOKEN, never NO_ANSWER: it was never placed, so it isn't looked for", async () => {
    expect(unanswered(new AlpacaError(503, "NO_TOKEN"))).toBe(false);
    expect(unanswered(new AlpacaError(null, "NO_TOKEN"))).toBe(false);
    const order = orderBody({ symbol: "AAPL", amountCents: 100, clientOrderId: "jane_move-1" });
    const buy = (send: typeof fetch) => {
      const orders = alpacaSandbox(ALPACA_ADAPTERS.orders, { env: clientCredentials(), send });
      return inGrant(ALPACA_ADAPTERS.orders, () => orders.placeOrder(ACCOUNT, order));
    };
    const none = tokenHosts({ token: () => json({}, 503) });
    await expect(buy(none.send)).rejects.toMatchObject({ status: 503, code: "NO_TOKEN" });
    expect(none.brokerCalls()).toEqual([]);
    // Refused with a 401, then no new token to be had: the 401 means no order, so the same.
    const later = tokenHosts({
      token: (n) => (n === 1 ? issued(1) : json({}, 503)),
      broker: refused401,
    });
    await expect(buy(later.send)).rejects.toMatchObject({ status: 503, code: "NO_TOKEN" });
    expect(later.brokerCalls().map((call) => call.method)).toEqual(["POST"]);
  });

  it("a refused call carries its status and our code, never the token", async () => {
    const fake = tokenHosts({
      broker: (call) => json({ code: 40310000, message: `refused ${call.authorization}` }, 403),
    });
    const error = await funding(clientCredentials(), fake.send)
      .aprTiers()
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 403, code: "REFUSED", partnerCode: 40310000 });
    expect((error as Error).message).toBe("Alpaca request failed: REFUSED (HTTP 403)");
    // A 403 isn't a 401: no new token for it.
    expect(fake.tokenRequests()).toHaveLength(1);
  });

  it("gives back Alpaca's data and nothing of the token: the client is methods only", async () => {
    const fake = tokenHosts();
    const alpaca = funding(clientCredentials(), fake.send);
    const tiers = await alpaca.aprTiers();
    expect(JSON.stringify(tiers)).not.toContain(tokenOf(1));
    expect(JSON.stringify(alpaca)).toBe("{}");
    expect(Object.values(alpaca).every((value) => typeof value === "function")).toBe(true);
  });

  it("is code that logs nothing and stores nothing: no console and no database in the client", () => {
    const code = readFileSync("src/lib/connectors/alpaca/api.ts", "utf8");
    expect(code).not.toMatch(/\bconsole\b/);
    expect(code).not.toMatch(
      /from\s+["'](?:@\/lib\/db[^"']*|@prisma\/client|@\/generated[^"']*)["']/,
    );
  });
});

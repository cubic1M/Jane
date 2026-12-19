import { describe, expect, it, vi } from "vitest";
import { ALPACA, ALPACA_ADAPTERS } from "@/config/connectors";
import { TEST_KEYS, fakeAlpaca } from "./__fixtures__";
import { alpacaSandbox } from "./api";

// guardedFetch is the adapter's only fetch (spec step 302, item 2): every request the client makes
// goes through the guard, which is watched here, and none goes around it. The guard's own rules
// (the sandbox host only) are in api.test.ts and contract.test.ts.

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

describe("the client's one send", () => {
  it("is the guard's: each request the client makes passes through it, and only then is sent", async () => {
    const fake = fakeAlpaca({
      "GET /v1/cash_interest/apr_tiers": { json: { apr_tiers: [] } },
    });
    const sent: string[] = [];
    const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(String(input));
      return fake.send(input, init);
    }) as typeof fetch;
    for (const id of Object.values(ALPACA_ADAPTERS)) {
      await expect(alpacaSandbox(id, { env: TEST_KEYS, send }).aprTiers()).resolves.toEqual([]);
    }
    const url = `${ALPACA.sandbox}/v1/cash_interest/apr_tiers`;
    expect(guard.through).toEqual([url, url, url]);
    expect(sent).toEqual(guard.through);
  });
});

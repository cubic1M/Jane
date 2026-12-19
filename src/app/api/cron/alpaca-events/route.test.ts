import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The events cron for Alpaca's sandbox (spec step 302): a cron route, refused without the cron
// secret, that does nothing at all (no network, no write) unless the core's switch is on and both
// keys are set and Alpaca isn't stopped, and isn't on Vercel's schedule.

const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/health", () => ({
  recordRun: vi.fn((_name: string, run: () => Promise<unknown>) => run()),
}));
vi.mock("@/lib/connectors/requeue", () => ({ requeueStranded: vi.fn(async () => 1) }));
vi.mock("@/lib/connectors/alpaca/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/alpaca/events")>()),
  readAlpacaEvents: vi.fn(async () => ({ ran: true, streams: [] })),
}));

import { ACCESS_MAP } from "@/config/access-map";
import { ALPACA } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { EventsUnread, readAlpacaEvents } from "@/lib/connectors/alpaca/events";
import { requeueStranded } from "@/lib/connectors/requeue";
import { recordRun } from "@/lib/health";
import { GET } from "./route";

const ON = { production: false, local: true };
const call = (authorization = "Bearer right") =>
  GET(new Request("https://jane.test/api/cron/alpaca-events", { headers: { authorization } }));

beforeEach(() => {
  vi.clearAllMocks();
  locks.core = ON;
  vi.stubEnv("CRON_SECRET", "right");
  vi.stubEnv(ALPACA.keyEnv, "test-key-id-not-alpacas");
  vi.stubEnv(ALPACA.secretEnv, "test-secret-not-alpacas");
  vi.stubEnv("OPS_SWITCHES", "");
  vi.stubEnv("CONNECTORS_KILLED", "");
  for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  locks.core = undefined;
});

const ranNothing = () => {
  expect(recordRun).not.toHaveBeenCalled();
  expect(requeueStranded).not.toHaveBeenCalled();
  expect(readAlpacaEvents).not.toHaveBeenCalled();
};

describe("GET /api/cron/alpaca-events", () => {
  it("is declared a cron route, and isn't on Vercel's schedule", () => {
    expect(ACCESS_MAP["src/app/api/cron/alpaca-events/route.ts"]).toBe("cron");
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string }[] };
    expect(vercel.crons.map((cron) => cron.path)).not.toContain("/api/cron/alpaca-events");
  });

  it("refuses a request without the cron secret, and runs nothing", async () => {
    expect((await call("Bearer wrong")).status).toBe(401);
    expect((await call("")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    ranNothing();
  });

  it("does nothing while the core's switch is off", async () => {
    locks.core = undefined;
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ran: false, why: "off" });
    // Off in production too, where only the core's production side would open it.
    locks.core = { production: false, local: false };
    expect(await (await call()).json()).toEqual({ ran: false, why: "off" });
    ranNothing();
  });

  it("does nothing with a key missing or blank", async () => {
    for (const [name, value] of [
      [ALPACA.keyEnv, ""],
      [ALPACA.secretEnv, "  "],
    ] as const) {
      vi.stubEnv(name, value);
      expect(await (await call()).json()).toEqual({ ran: false, why: "keys" });
    }
    ranNothing();
  });

  it("does nothing while connectors are killed, or any of Alpaca's adapters is", async () => {
    vi.stubEnv("KILL_CONNECTORS", "1");
    expect(await (await call()).json()).toEqual({ ran: false, why: "killed" });
    vi.stubEnv("KILL_CONNECTORS", "");
    for (const id of ["alpaca_sandbox", "alpaca_sandbox_funding", "x, alpaca_sandbox_orders"]) {
      vi.stubEnv("CONNECTORS_KILLED", id);
      expect(await (await call()).json(), id).toEqual({ ran: false, why: "killed" });
    }
    ranNothing();
  });

  it("with the core on and both keys set, queues stranded moves and reads the streams, on the cron's record", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ran: true, streams: [], requeued: 1 });
    expect(recordRun).toHaveBeenCalledWith("alpaca-events", expect.any(Function));
    expect(requeueStranded).toHaveBeenCalledTimes(1);
    expect(readAlpacaEvents).toHaveBeenCalledTimes(1);
  });

  it("answers 502 with the streams' summaries when one couldn't be read", async () => {
    const streams = [
      {
        stream: "accounts",
        events: 0,
        applied: 0,
        repeats: 0,
        notOurs: 0,
        passedOver: 0,
        held: false,
        cut: false,
        failed: "500",
      },
    ] as const;
    vi.mocked(readAlpacaEvents).mockRejectedValueOnce(new EventsUnread([...streams]));
    const response = await call();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ran: true, streams });
  });

  it("lets any other failure reach the cron's record", async () => {
    vi.mocked(readAlpacaEvents).mockRejectedValueOnce(new Error("boom"));
    await expect(call()).rejects.toThrow("boom");
  });
});

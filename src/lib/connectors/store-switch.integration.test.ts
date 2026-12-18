import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// KILL_CONNECTORS thrown from /admin/health lives in the ops store (src/lib/ops-switches.ts), not in
// the environment, and applies only where something reads the store. The permission core reads it
// itself before every plan, yes, run and consent: a process that sends no email, calls no Claude
// and syncs no bank would otherwise never see the stop.
//
// The store's rows here are a stand-in handed to the real freshSwitches (the OPS_SWITCHES gate, its
// cache and rememberStoredSwitches all run). The table itself is shared by every test file running
// at once, and src/lib/ops-switches.integration.test.ts empties it and asserts all it holds.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));
// What the ops store holds, and how often it was read.
const store = vi.hoisted(() => ({ on: [] as string[], reads: 0 }));
vi.mock("@/lib/system-db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/system-db")>();
  const standIn = {
    opsSwitch: {
      findMany: async () => {
        store.reads += 1;
        return store.on.map((name) => ({ name, on: true }));
      },
    },
  };
  return {
    ...original,
    // Only the emergency switches' own read (its reason starts so); everything else is the database.
    systemDb: (why: string, client?: Parameters<typeof original.systemDb>[1]) =>
      why.startsWith("The emergency switches")
        ? (standIn as unknown as ReturnType<typeof original.systemDb>)
        : original.systemDb(why, client),
  };
});

import { CONNECTOR_HOLD_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS, killed } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { forgetSwitchesForTests } from "@/lib/ops-switches";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { connectionsView, grantConsent } from "./consent";
import { answerAction, executeAction, planAction, type PlannedAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";
import { connectorStatus } from "./status";

const url = process.env.TEST_DATABASE_URL;
const MINUTE = 60 * 1000;
const T0 = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
const afterHold = new Date(T0.getTime() + (CONNECTOR_HOLD_MINUTES.money + 1) * MINUTE);
const system = () => systemDb("Test: reads what the pipeline wrote", db);

describe.runIf(url)("KILL_CONNECTORS thrown in the ops store", () => {
  const people: string[] = [];
  let calls: FakeCalls;

  // The switch as /admin/health throws it; forgetting what was read stands for the few seconds
  // the app keeps an answer (OPS_SWITCH_CACHE_MS).
  const throwSwitch = (...names: string[]) => {
    store.on = names;
    forgetSwitchesForTests();
  };
  const yes = (plan: PlannedAction) => ({
    yes: true as const,
    amountCents: plan.amountCents,
    fingerprint: plan.fingerprint,
  });
  const plan = (userId: string) =>
    planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID(), now: T0 },
    );
  async function sample() {
    const id = await samplePerson(db);
    people.push(id);
    await grantConsent(id, "fake_sandbox", ["move_own_money"], { now: T0 });
    return id;
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    vi.stubEnv("OPS_SWITCHES", "1");
    locks.core = { production: false, local: true };
    throwSwitch();
    store.reads = 0;
    const fake = fakeSandbox();
    calls = fake.calls;
    useConnectorsForTests([fake.connector]);
  });
  afterEach(() => {
    useConnectorsForTests(null);
    throwSwitch();
  });

  it("refuses a plan, a yes and a consent, with nothing else having read the store", async () => {
    const userId = await sample();
    const waiting = await plan(userId);

    throwSwitch("connectors");
    await expect(plan(userId)).rejects.toMatchObject({ reason: "killed" });
    await expect(answerAction(userId, waiting.id, yes(waiting), { now: T0 })).rejects.toMatchObject(
      { reason: "killed" },
    );
    await expect(
      grantConsent(userId, "fake_sandbox", ["move_own_money"], { now: T0 }),
    ).rejects.toMatchObject({ reason: "killed" });
    expect(killed("connectors")).toBe(true);
    expect(await system().connectorAction.count({ where: { userId } })).toBe(1);
    expect(
      (await system().connectorAction.findUniqueOrThrow({ where: { id: waiting.id } })).status,
    ).toBe("awaiting_yes");

    // Cleared in the store: it works again, with no deploy.
    throwSwitch();
    await expect(answerAction(userId, waiting.id, yes(waiting), { now: T0 })).resolves.toBe(
      "approved",
    );
  });

  it("ends a move already in its hold as refused, and the adapter is never called", async () => {
    const userId = await sample();
    const planned = await plan(userId);
    await answerAction(userId, planned.id, yes(planned), { now: T0 });

    throwSwitch("connectors");
    await expect(executeAction(userId, planned.id, { now: afterHold })).resolves.toBe("refused");
    expect(
      await system().connectorAction.findUniqueOrThrow({ where: { id: planned.id } }),
    ).toMatchObject({ status: "refused", reason: "killed" });
    expect(calls.act).toEqual([]);
  });

  it("shows on the settings page and the admin page as it applies", async () => {
    const userId = await samplePerson(db);
    people.push(userId);
    const offered = async () => (await connectionsView(userId)).available.map((a) => a.id);
    const forSamples = async () =>
      (await connectorStatus({ client: db })).adapters.find((a) => a.id === "fake_sandbox")
        ?.samplePeople;
    expect(await offered()).toEqual(["fake_sandbox"]);
    expect(await forSamples()).toBeNull();

    throwSwitch("connectors");
    expect(await offered()).toEqual([]);
    // Forgotten again, so the admin page's own read is what finds it.
    throwSwitch("connectors");
    expect(await forSamples()).toBe("killed");
  });

  it("reads the store at most once in a while, and never without OPS_SWITCHES=1", async () => {
    const userId = await sample();
    store.reads = 0;
    forgetSwitchesForTests();
    await plan(userId);
    await plan(userId);
    expect(store.reads).toBe(1);

    vi.stubEnv("OPS_SWITCHES", "");
    throwSwitch("connectors");
    store.reads = 0;
    await expect(plan(userId)).resolves.toMatchObject({ status: "awaiting_yes" });
    expect(store.reads).toBe(0);
  });
});

describe("every place that asks whether an adapter is available", () => {
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  }

  it("brings the stored switches up to date first", () => {
    const askers = files("src")
      .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
      .filter((path) => !path.startsWith("src/generated/") && !path.includes("/__fixtures__/"))
      // The registry defines it; it reads nothing and waits for nothing.
      .filter((path) => path !== "src/lib/connectors/registry.ts")
      .map((path) => ({ path, text: readFileSync(path, "utf8") }))
      .filter(({ text }) => /\bwhyUnavailable\(/.test(text));
    expect(askers.map((file) => file.path).sort()).toEqual([
      "src/lib/connectors/consent.ts",
      "src/lib/connectors/pipeline.ts",
      "src/lib/connectors/status.ts",
    ]);
    for (const { path, text } of askers) {
      const asks = [...text.matchAll(/\bwhyUnavailable\(/g)];
      for (const ask of asks) {
        // Within the function that asks: the nearest read above it, with no function start between.
        const above = text.slice(0, ask.index);
        const read = above.lastIndexOf("await freshSwitches({ client })");
        expect(read, `${path}: whyUnavailable with no freshSwitches above it`).toBeGreaterThan(-1);
        expect(above.slice(read), `${path}: freshSwitches belongs to another function`).not.toMatch(
          /\n(export )?(async )?function /,
        );
      }
    }
  });
});

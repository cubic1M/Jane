import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// /admin/connectors against a real, migrated Postgres: who each adapter is open to by the app's own
// locks (trial, sample and real people), key names set or missing with no value anywhere, people
// who allowed it, its last move and last failure, and the live AI grants by AI. Restored from
// b4adeb942 (Lean cut 8, #2473) and rewritten on the test fixtures: no adapter is registered yet.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const ON = { production: false, local: true };
const locks = vi.hoisted(() => ({ core: undefined as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeConnector, fakeSandbox, fakeTwin } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { grantAccess, grantConsent, revokeGrant } from "./consent";
import { planAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";
import { connectorStatus } from "./status";

const url = process.env.TEST_DATABASE_URL;
const SECRET = "never-shown-key-value";
const LOCAL = { NODE_ENV: "test" };
const DAY = 24 * 60 * 60 * 1000;
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };
// A grantee no other test uses: the counts are across everyone.
const GRANTEE = `status-${crypto.randomUUID().slice(0, 8)}.example`;
// And a twin under an id no other file uses: its last move and last failure are read across
// everyone too, and other files leave refused moves under "fake_twin" while they run.
const TWIN = `status_twin_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

describe.runIf(url)("the admin's view of the adapters", () => {
  const people: string[] = [];
  let failedAt: Date;

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    locks.core = ON;
    useConnectorsForTests([fakeSandbox().connector]);
    const person = await samplePerson(db);
    people.push(person);
    await grantConsent(person, "fake_sandbox", ["move_own_money"]);
    const plan = await planAction(
      person,
      "fake_sandbox",
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID() },
    );
    failedAt = (
      await systemDb("Test: a failed move for the admin's view", db).connectorAction.update({
        where: { id: plan.id },
        data: { status: "failed", reason: "act_failed" },
      })
    ).updatedAt;
    const expires = new Date(Date.now() + 30 * DAY);
    const terms = {
      grantee: GRANTEE,
      scopes: ["move_own_money"],
      maxMoveCents: null,
      maxDayCents: null,
      maxMovesPerDay: null,
      expiresAt: expires,
    };
    await grantAccess(person, terms, WORDS);
    // Another person's grant to the same AI, revoked: not live, so not counted.
    const other = await samplePerson(db);
    people.push(other);
    await revokeGrant(other, await grantAccess(other, terms, WORDS));
  });
  afterAll(async () => {
    useConnectorsForTests(null);
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    locks.core = ON;
    useConnectorsForTests([
      fakeTwin({ id: TWIN }).connector,
      fakeSandbox().connector,
      fakeConnector().connector,
    ]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("says who each is open to, by the app's own locks, the trial check first", async () => {
    const view = async () => {
      const { adapters } = await connectorStatus({ client: db, env: LOCAL });
      return (id: string) => {
        const row = adapters.find((r) => r.id === id)!;
        return [row.reach, row.trialPeople, row.samplePeople, row.realPeople];
      };
    };
    const who = await view();
    expect(who(TWIN)).toEqual(["none", null, null, "sandbox_for_samples"]);
    expect(who("fake_sandbox")).toEqual(["sandbox", "trial", null, "sandbox_for_samples"]);
    expect(who("fake_transfers")).toEqual(["real", "trial", "real_for_real", "switched_off"]);
    // The core off, as the code stands: open to nobody. Who the person is still comes first, so
    // the wrong person keeps their own reason and only the right one reads "off".
    locks.core = undefined;
    const off = await view();
    expect(off(TWIN)).toEqual(["none", "off", "off", "sandbox_for_samples"]);
    expect(off("fake_sandbox")).toEqual(["sandbox", "trial", "off", "sandbox_for_samples"]);
    expect(off("fake_transfers")).toEqual(["real", "trial", "real_for_real", "off"]);
  });

  it("counts the people who allowed it, its last move and its last failure", async () => {
    const { adapters } = await connectorStatus({ client: db, env: LOCAL });
    const sandbox = adapters.find((r) => r.id === "fake_sandbox")!;
    expect(sandbox.allowed).toBeGreaterThanOrEqual(1);
    expect(sandbox.lastMove).toBeInstanceOf(Date);
    expect(sandbox.lastFailure?.reason).toBeTruthy();
    expect(sandbox.lastFailure!.at.getTime()).toBeGreaterThanOrEqual(failedAt.getTime());
    // Nobody has used this file's twin: no move, no failure, nobody allowed.
    expect(adapters.find((r) => r.id === TWIN)).toMatchObject({
      allowed: 0,
      lastMove: null,
      lastFailure: null,
    });
  });

  it("names its keys set or missing, carries no value, and a twin has none", async () => {
    const view = await connectorStatus({
      client: db,
      env: { ...LOCAL, ALPACA_BROKER_KEY_ID: SECRET },
    });
    expect(view.adapters.find((r) => r.id === "fake_sandbox")!.keys).toEqual([
      { name: "ALPACA_BROKER_KEY_ID", set: true },
      { name: "ALPACA_BROKER_SECRET_KEY", set: false },
    ]);
    expect(view.adapters.find((r) => r.id === TWIN)!.keys).toEqual([]);
    expect(JSON.stringify(view)).not.toContain(SECRET);
  });

  it("counts live AI grants by AI, and not a revoked one", async () => {
    const { grants } = await connectorStatus({ client: db, env: LOCAL });
    expect(grants.find((g) => g.grantee === GRANTEE)).toEqual({ grantee: GRANTEE, live: 1 });
  });

  it("stops counting a grant once it has run out, revoked or not", async () => {
    // The one live grant ends in 30 days: a minute before that it counts, a minute after it doesn't.
    const end = Date.now() + 30 * DAY;
    const at = async (when: number) =>
      (await connectorStatus({ client: db, env: LOCAL, now: new Date(when) })).grants.find(
        (g) => g.grantee === GRANTEE,
      );
    expect(await at(end - 60 * 60 * 1000)).toEqual({ grantee: GRANTEE, live: 1 });
    expect(await at(end + 60 * 60 * 1000)).toBeUndefined();
  });
});

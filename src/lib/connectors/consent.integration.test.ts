import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A person's consent to an adapter against a real, migrated Postgres, through the settings page's
// own actions. Restored from b4adeb942's consent-vault test (Lean cut 8, #2473) for the account:
// its consent parts only, since the vault isn't restored; the core's own switch, mocked here, in
// place of the CONNECTORS env var.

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
const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: vi.fn(async () => ({ id: session.userId })),
  getCurrentUser: vi.fn(async () => ({ id: session.userId })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { allowConnector, revokeConnector } from "@/app/settings/connections/actions";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeConnector, fakeSandbox } from "./__fixtures__/connectors";
import { realPerson, removePeople, samplePerson, trialPerson } from "./__fixtures__/people";
import {
  ConsentError,
  connectionsView,
  consentCovers,
  currentScopes,
  grantConsent,
  revokeConsent,
} from "./consent";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what consent wrote", db);

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const one of [value].flat()) data.append(name, one);
  }
  return data;
};

describe.runIf(url)("a person's consent to an adapter", () => {
  const people: string[] = [];
  let real: string;
  let sample: string;
  let trial: string;

  async function another() {
    const id = await samplePerson(db);
    people.push(id);
    return id;
  }

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    real = await realPerson(db);
    sample = await samplePerson(db);
    trial = await trialPerson(db);
    people.push(real, sample, trial);
  });
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = ON;
    // The sandbox serves sample people; the "real" one is refused (switched off in code).
    useConnectorsForTests([fakeConnector().connector, fakeSandbox().connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  describe("consent", () => {
    it("is refused while the core's switch is off, whatever CONNECTORS says", async () => {
      locks.core = undefined;
      vi.stubEnv("CONNECTORS", "1");
      await expect(grantConsent(sample, "fake_sandbox", ["move_own_money"])).rejects.toMatchObject({
        reason: "off",
      });
      vi.stubEnv("CONNECTORS", "");
    });

    it("gives the sandbox to sample data only, and a real adapter to nobody yet", async () => {
      await expect(grantConsent(real, "fake_sandbox", ["move_own_money"])).rejects.toMatchObject({
        reason: "sandbox_for_samples",
      });
      await expect(grantConsent(real, "fake_transfers", ["move_own_money"])).rejects.toMatchObject({
        reason: "switched_off",
      });
      await expect(grantConsent(trial, "fake_transfers", ["move_own_money"])).rejects.toMatchObject(
        { reason: "trial" },
      );
      await expect(grantConsent(trial, "fake_sandbox", ["move_own_money"])).rejects.toMatchObject({
        reason: "trial",
      });
      await expect(
        grantConsent(sample, "fake_transfers", ["move_own_money"]),
      ).rejects.toMatchObject({ reason: "real_for_real" });
    });

    it("takes only the scopes the adapter asks for", async () => {
      await expect(grantConsent(sample, "fake_sandbox", ["place_orders"])).rejects.toThrow(
        ConsentError,
      );
      await expect(grantConsent(sample, "fake_sandbox", ["made_up"])).rejects.toThrow(ConsentError);
      await expect(grantConsent(sample, "fake_sandbox", [])).rejects.toMatchObject({
        reason: "scopes",
      });
      await expect(grantConsent(sample, "nope", ["move_own_money"])).rejects.toMatchObject({
        reason: "unknown",
      });
    });

    it("records the consent, covers the adapter, and keeps history when revoked", async () => {
      const person = await another();
      const { connector } = fakeSandbox();
      await grantConsent(person, "fake_sandbox", ["move_own_money"]);
      expect(await currentScopes(person, "fake_sandbox")).toEqual(["move_own_money"]);
      expect(await consentCovers(person, connector)).toBe(true);
      expect(await revokeConsent(person, "fake_sandbox")).toBe(true);
      expect(await consentCovers(person, connector)).toBe(false);
      expect(await revokeConsent(person, "fake_sandbox")).toBe(false);
      const view = await connectionsView(person);
      expect(view.current).toEqual([]);
      expect(view.past[0]).toMatchObject({ name: "Fake Sandbox", replaced: false });
      expect(view.available.map((c) => c.id)).toEqual(["fake_sandbox"]);
      const row = await system().connectorConsent.findFirstOrThrow({ where: { userId: person } });
      expect(row).toMatchObject({ kind: "connector", revokedReason: "revoked" });
      const events = await system().auditLog.findMany({
        where: { targetId: person, event: { startsWith: "connector_consent" } },
        select: { event: true },
      });
      expect(events.map((e) => e.event)).toEqual(
        expect.arrayContaining(["connector_consent_granted", "connector_consent_revoked"]),
      );
    });

    it("a new consent replaces the old one: one current, the rest history, stamped replaced", async () => {
      const person = await another();
      const now = new Date("2026-11-06T12:00:00Z");
      await grantConsent(person, "fake_sandbox", ["move_own_money"], { now });
      await grantConsent(person, "fake_sandbox", ["move_own_money"], { now });
      const rows = await system().connectorConsent.findMany({
        where: { userId: person, connectorId: "fake_sandbox" },
        select: { revokedAt: true, revokedReason: true },
      });
      expect(rows).toHaveLength(2);
      expect(rows.filter((r) => r.revokedAt === null)).toHaveLength(1);
      expect(rows.filter((r) => r.revokedReason === "replaced")).toHaveLength(1);
    });

    it("stays one current consent when Allow is tapped several times at once, and every tap goes through", async () => {
      const person = await another();
      const taps = await Promise.allSettled(
        Array.from({ length: 6 }, () => grantConsent(person, "fake_sandbox", ["move_own_money"])),
      );
      // One writer at a time for a person: no tap is lost to a deadlock.
      expect(taps.map((tap) => tap.status)).toEqual(Array(6).fill("fulfilled"));
      const rows = await system().connectorConsent.findMany({
        where: { userId: person, connectorId: "fake_sandbox" },
        select: { revokedAt: true, revokedReason: true },
      });
      expect(rows).toHaveLength(6);
      expect(rows.filter((r) => r.revokedAt === null)).toHaveLength(1);
      expect(rows.filter((r) => r.revokedReason === "replaced")).toHaveLength(5);
    });

    it("writes the revocation to the audit trail once, and nothing more on a second tap", async () => {
      const person = await another();
      await grantConsent(person, "fake_sandbox", ["move_own_money"]);
      const events = async () =>
        (
          await system().auditLog.findMany({
            where: { targetId: person, event: "connector_consent_revoked" },
            select: { id: true },
          })
        ).length;
      expect(await revokeConsent(person, "fake_sandbox")).toBe(true);
      expect(await events()).toBe(1);
      expect(await revokeConsent(person, "fake_sandbox")).toBe(false);
      expect(await events()).toBe(1);
    });

    it("never shows a real person the sandbox, nor anything while the core is off", async () => {
      expect((await connectionsView(real)).available).toEqual([]);
      locks.core = undefined;
      const view = await connectionsView(sample);
      expect(view.on).toBe(false);
      expect(view.available).toEqual([]);
    });
  });

  describe("the settings page's actions", () => {
    it("allow and revoke for the signed-in person", async () => {
      const person = await another();
      session.userId = person;
      await allowConnector(form({ connectorId: "fake_sandbox", scope: ["move_own_money"] }));
      expect(await currentScopes(person, "fake_sandbox")).toEqual(["move_own_money"]);
      await revokeConnector(form({ connectorId: "fake_sandbox" }));
      expect(await currentScopes(person, "fake_sandbox")).toBeNull();
    });

    it("can't revoke someone else's consent", async () => {
      const victim = await another();
      const attacker = await another();
      await grantConsent(victim, "fake_sandbox", ["move_own_money"]);
      session.userId = attacker;
      await revokeConnector(form({ connectorId: "fake_sandbox" }));
      await revokeConnector(form({ connectorId: "fake_sandbox", userId: victim }));
      expect(await currentScopes(victim, "fake_sandbox")).toEqual(["move_own_money"]);
      expect(await currentScopes(attacker, "fake_sandbox")).toBeNull();
    });

    it("allowing answers 404 while the core is off; revoking still works", async () => {
      const person = await another();
      await grantConsent(person, "fake_sandbox", ["move_own_money"]);
      locks.core = undefined;
      session.userId = person;
      await expect(
        allowConnector(form({ connectorId: "fake_sandbox", scope: ["move_own_money"] })),
      ).rejects.toThrow();
      await revokeConnector(form({ connectorId: "fake_sandbox" }));
      expect(await currentScopes(person, "fake_sandbox")).toBeNull();
    });
  });
});

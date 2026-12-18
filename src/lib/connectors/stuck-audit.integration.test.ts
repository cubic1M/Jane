import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The team's mark on a move stuck in running (./stuck.ts) and its audit row are one change: if
// the audit write fails after it is sent, the mark is undone with it, and the team can mark again.
// The audit write here really reaches the database before it fails, so an audit row written
// outside the mark's own transaction would be left behind and seen.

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
// What happens once an audit row has been written.
const audits = vi.hoisted(() => ({ after: null as null | ((event: string) => void) }));
vi.mock("@/lib/audit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...original,
    logAudit: async (...args: Parameters<typeof original.logAudit>) => {
      await original.logAudit(...args);
      audits.after?.(args[1]);
    },
  };
});

import { CONNECTOR_STUCK_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { grantConsent } from "./consent";
import { answerAction, planAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";
import { markStuck } from "./stuck";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads what a mark left", db);
const MINUTE = 60 * 1000;

describe.runIf(url)("marking a stuck move", () => {
  const people: string[] = [];

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    locks.core = { production: false, local: true };
    audits.after = null;
    useConnectorsForTests([fakeSandbox().connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("is undone, audit row and all, when the audit write fails", async () => {
    const userId = await samplePerson(db);
    people.push(userId);
    await grantConsent(userId, "fake_sandbox", ["move_own_money"]);
    const planned = await planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID() },
    );
    await answerAction(userId, planned.id, {
      yes: true,
      amountCents: planned.amountCents,
      fingerprint: planned.fingerprint,
    });
    const stuck = await system().connectorAction.update({
      where: { id: planned.id },
      data: { status: "running" },
    });
    const later = new Date(stuck.updatedAt.getTime() + (CONNECTOR_STUCK_MINUTES + 1) * MINUTE);
    const marks = () =>
      system().auditLog.count({
        where: { event: "connector_action_marked", targetId: planned.id },
      });

    audits.after = (event) => {
      if (event === "connector_action_marked") throw new Error("audit down");
    };
    await expect(markStuck(planned.id, "failed", "admin_1", { now: later })).rejects.toThrow(
      "audit down",
    );
    expect(
      await system().connectorAction.findUniqueOrThrow({ where: { id: planned.id } }),
    ).toMatchObject({ status: "running", reason: null });
    expect(await marks()).toBe(0);

    audits.after = null;
    await expect(markStuck(planned.id, "failed", "admin_1", { now: later })).resolves.toBe(true);
    expect(
      await system().connectorAction.findUniqueOrThrow({ where: { id: planned.id } }),
    ).toMatchObject({ status: "failed", reason: "marked_by_team" });
    expect(await marks()).toBe(1);
    // Once: a second mark finds nothing running.
    await expect(markStuck(planned.id, "succeeded", "admin_1", { now: later })).resolves.toBe(
      false,
    );
    expect(await marks()).toBe(1);
  });
});

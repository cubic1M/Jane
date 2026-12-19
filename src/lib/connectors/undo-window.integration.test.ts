import { readdirSync, readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// One undo window, not two (spec step 309, item 3): for money, the pipeline's hold is the one-day
// delay TRANSFER_DELAY_DAYS promises. A cancel during it reaches no partner; the move runs once,
// when it's over, and the adapter is handed that day to send it for (the person's own day, not
// UTC's), so nothing adds a second day. The stand-in's transfers
// (src/lib/money-movement/transfers.ts) keep their own delay for their own callers, which never go
// through the core.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
const locks = vi.hoisted(() => ({ core: { production: false, local: true } as unknown }));
vi.mock("@/config/real-money", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/real-money")>()),
  get PERMISSION_CORE() {
    return locks.core;
  },
}));

import { CONNECTOR_HOLD_MINUTES } from "@/config/connectors";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { TRANSFER_DELAY_DAYS } from "@/config/money-movement";
import { isoDay } from "@/lib/dates";
import { db } from "@/lib/db";
import { runDueJobs } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { localDate } from "@/lib/today";
import { fakeSandbox, fakeTwin, type FakeCalls } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { grantConsent } from "./consent";
import { answerAction, cancelAction, executeAction, planAction } from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: reads the undo window", db);
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// In the past, so the jobs queue (which runs its handlers at the real time) finds it due.
const T0 = new Date(Date.now() - 4 * DAY);
const holdEnds = new Date(T0.getTime() + CONNECTOR_HOLD_MINUTES.money * MINUTE);
// A zone whose day isn't UTC's at the moment the hold ends: fourteen hours ahead once it's 10:00
// UTC (already tomorrow there), ten hours behind before that (still yesterday there).
const ZONE = holdEnds.getUTCHours() >= 10 ? "Pacific/Kiritimati" : "Pacific/Honolulu";

describe("the hold", () => {
  it("is the one undo window for money: the stand-in's one day, kept by the pipeline alone", () => {
    expect(CONNECTOR_HOLD_MINUTES.money).toBe(TRANSFER_DELAY_DAYS * 24 * 60);
    // Nothing in the core reaches the stand-in's transfers, whose own delay would be a second day.
    const core = readdirSync("src/lib/connectors", { recursive: true, encoding: "utf8" })
      .filter((path) => /\.ts$/.test(path) && !/\.test\.ts$/.test(path))
      .map((path) => readFileSync(`src/lib/connectors/${path}`, "utf8"));
    expect(core.length).toBeGreaterThan(5);
    for (const source of core) expect(source).not.toMatch(/money-movement\/transfers/);
  });
});

describe.runIf(url)("the undo window against a real database", () => {
  const people: string[] = [];
  let calls: FakeCalls;

  async function approved(connectorId = "fake_sandbox") {
    const userId = await samplePerson(db);
    people.push(userId);
    await grantConsent(userId, connectorId, ["move_own_money"], { now: T0 });
    const plan = await planAction(
      userId,
      connectorId,
      { to: "Savings", amountCents: 8412 },
      { idempotencyKey: crypto.randomUUID(), now: T0 },
    );
    await answerAction(
      userId,
      plan.id,
      { yes: true, amountCents: plan.amountCents, fingerprint: plan.fingerprint },
      { now: T0 },
    );
    return { userId, id: plan.id };
  }

  beforeAll(() => vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64")));
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    vi.stubEnv("CONNECTORS_KILLED", "");
    const money = fakeSandbox();
    calls = money.calls;
    // Something that moves no money: a few minutes' hold, enough to catch a wrong tap.
    const other = fakeTwin({ movesMoney: false, act: money.connector.act });
    useConnectorsForTests([money.connector, other.connector]);
  });
  afterEach(() => useConnectorsForTests(null));

  it("lasts the transfer delay for money, and a few minutes for anything else", async () => {
    const money = await approved();
    const other = await approved("fake_twin");
    const rows = await system().connectorAction.findMany({
      where: { id: { in: [money.id, other.id] } },
      select: { id: true, approvedAt: true, runAt: true },
    });
    const held = (id: string) => {
      const row = rows.find((r) => r.id === id)!;
      return row.runAt!.getTime() - row.approvedAt!.getTime();
    };
    expect(held(money.id)).toBe(TRANSFER_DELAY_DAYS * DAY);
    expect(held(other.id)).toBe(CONNECTOR_HOLD_MINUTES.other * MINUTE);
  });

  it("can be cancelled in Jane while it lasts, and then nothing reaches a partner", async () => {
    const { userId, id } = await approved();
    await expect(
      cancelAction(userId, id, { now: new Date(T0.getTime() + 12 * 60 * MINUTE) }),
    ).resolves.toBe(true);
    await runDueJobs({ now: new Date(holdEnds.getTime() + MINUTE), userIds: [userId] });
    await expect(executeAction(userId, id, { now: holdEnds })).resolves.toBe("skipped");
    expect(calls.act).toEqual([]);
    expect(calls.cancel).toEqual([]);
    expect((await system().connectorAction.findUniqueOrThrow({ where: { id } })).status).toBe(
      "cancelled",
    );
  });

  it("runs the move once when it's over, sent for that day, the person's own, with no second wait", async () => {
    const { userId, id } = await approved();
    await system().user.update({ where: { id: userId }, data: { timezone: ZONE } });
    await expect(
      executeAction(userId, id, { now: new Date(holdEnds.getTime() - MINUTE) }),
    ).resolves.toBe("skipped");
    await expect(executeAction(userId, id, { now: holdEnds })).resolves.toBe("partner_pending");
    await expect(
      executeAction(userId, id, { now: new Date(holdEnds.getTime() + MINUTE) }),
    ).resolves.toBe("skipped");
    expect(calls.act).toHaveLength(1);
    const today = localDate(holdEnds, ZONE);
    expect(calls.act[0]).toMatchObject({ now: holdEnds, today });
    // Their day where they are, which here isn't UTC's.
    expect(today).not.toBe(isoDay(holdEnds));
    // The hold crossed midnight: the day it's sent for is the day it runs, not the day of the yes.
    expect(today).not.toBe(localDate(T0, ZONE));
  });

  it("is sent for US Pacific's day when the person's zone isn't known", async () => {
    const { userId, id } = await approved();
    await expect(executeAction(userId, id, { now: holdEnds })).resolves.toBe("partner_pending");
    expect(calls.act[0]).toMatchObject({ today: localDate(holdEnds, null) });
  });
});

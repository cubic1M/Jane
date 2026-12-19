import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// "Who can act on your account" (/settings/connections, spec step 309 item 7) rendered from a real,
// migrated Postgres: each AI's grant with its words, limits, end date, last use and a Revoke, and
// the moves waiting for the person's yes with their exact amounts. Opening it sets nothing off:
// its render writes no audit row, analytics event or job and calls no after(), and the page is
// never kept in the browser's memory.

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
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => undefined),
  after: vi.fn(),
}));
// The shared header has its own tests; here it's only in the way.
vi.mock("@/components/app-header", () => ({ AppHeader: () => null }));
// What a render must never set off, watched while each still does its work.
vi.mock("@/lib/analytics", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/analytics")>();
  return { ...original, track: vi.fn(original.track) };
});
vi.mock("@/lib/audit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/audit")>();
  return { ...original, logAudit: vi.fn(original.logAudit) };
});
vi.mock("@/lib/jobs", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/jobs")>();
  return { ...original, enqueueJob: vi.fn(original.enqueueJob) };
});

import { after } from "next/server";
import { KILL_SWITCH_VARS } from "@/config/kill-switches";
import { track } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { fakeSandbox } from "@/lib/connectors/__fixtures__/connectors";
import { removePeople, samplePerson } from "@/lib/connectors/__fixtures__/people";
import { grantAccess, grantConsent } from "@/lib/connectors/consent";
import { planAction } from "@/lib/connectors/pipeline";
import { useConnectorsForTests } from "@/lib/connectors/registry";
import { momentLabel } from "@/lib/day-label";
import { db } from "@/lib/db";
import { enqueueJob } from "@/lib/jobs";
import { systemDb } from "@/lib/system-db";
import { timezoneOf } from "@/lib/today";
import { ConnectionsContent } from "./connections";
import * as page from "./page";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: what opening the connections page wrote", db);
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(Date.now() - DAY);
const EXPIRES = new Date(Date.now() + 30 * DAY);
const WORDS = { version: "test-1", text: "TEST ONLY: stand-in for the grant screen's words." };

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("the connections page", () => {
  it("is never kept in the browser's memory: a revoked grant must never show as live", () => {
    expect(page.unstable_dynamicStaleTime).toBe(0);
  });
});

describe.runIf(url)("the connections page, rendered", () => {
  const people: string[] = [];
  let userId: string;
  let grant: string;
  let proposedAt: Date;

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 2).toString("base64"));
    for (const name of KILL_SWITCH_VARS) vi.stubEnv(name, "");
    locks.core = ON;
    useConnectorsForTests([fakeSandbox().connector]);
    userId = await samplePerson(db);
    people.push(userId);
    await grantConsent(userId, "fake_sandbox", ["move_own_money"], { now: T0 });
    grant = await grantAccess(
      userId,
      {
        grantee: "claude.ai",
        scopes: ["move_own_money"],
        maxMoveCents: 5000,
        maxDayCents: 10_000,
        maxMovesPerDay: 2,
        expiresAt: EXPIRES,
      },
      WORDS,
      { now: T0 },
    );
    const plan = await planAction(
      userId,
      "fake_sandbox",
      { to: "Savings", amountCents: 2500 },
      { idempotencyKey: crypto.randomUUID(), now: T0, grant: { id: grant, grantee: "claude.ai" } },
    );
    proposedAt = (await system().connectorAction.findUniqueOrThrow({ where: { id: plan.id } }))
      .createdAt;
    useConnectorsForTests(null);
  });
  afterAll(async () => {
    await removePeople(db, people);
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    session.userId = userId;
    useConnectorsForTests([fakeSandbox().connector]);
    vi.clearAllMocks();
  });
  afterEach(() => useConnectorsForTests(null));

  // What the person's own rows say in the record, before and after a render.
  const written = async () =>
    Promise.all([
      system().auditLog.count({ where: { OR: [{ actorId: userId }, { targetId: userId }] } }),
      system().analyticsEvent.count({ where: { userId } }),
      system().job.count({ where: { payload: { path: ["userId"], equals: userId } } }),
    ]);
  const render = async () => text(renderToStaticMarkup(await ConnectionsContent()));

  it("shows each grant's words, limits, end date, last use and a Revoke, with the core off", async () => {
    locks.core = undefined;
    const timezone = await timezoneOf(userId);
    const day = (at: Date) => momentLabel(at, timezone, { year: true });
    const shown = await render();
    expect(shown).toContain("Who can act on your account");
    expect(shown).toContain("AIs you've allowed");
    expect(shown).toContain("claude.ai");
    expect(shown).toContain(`Allowed ${day(T0)}. Until ${day(EXPIRES)}.`);
    expect(shown).toContain("Up to $50.00 a move and $100.00 a day, at most 2 moves a day.");
    expect(shown).toContain(`Last used ${day(proposedAt)}.`);
    expect(shown).toContain("Move money between your own accounts, after your yes on that move");
    expect(shown).toContain(`What you agreed to ${WORDS.text}`);
    expect(shown).toContain("Revoke : claude.ai");
  });

  it("shows a move waiting for the person's yes with its exact amount, and who proposed it", async () => {
    locks.core = undefined;
    const off = await render();
    expect(off).toContain("Move $25.00 to Savings");
    expect(off).toContain("Proposed by claude.ai.");
    expect(off).toContain("Simulated: nothing real happens.");
    // The core off: no yes to give, and the move can still be cancelled.
    expect(off).toContain("Waiting for your yes on $25.00.");
    expect(off).toContain("Cancel : Move $25.00 to Savings");
    expect(off).not.toContain("Yes, $25.00");
    locks.core = ON;
    const on = await render();
    expect(on).toContain("Yes, $25.00");
    expect(on).not.toContain("Waiting for your yes");
  });

  it("sets nothing off from its render", async () => {
    const before = await written();
    locks.core = undefined;
    await render();
    locks.core = ON;
    await render();
    expect(await written()).toEqual(before);
    expect(track).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
    expect(enqueueJob).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
  });

  it("offers Cancel only while a move can still be taken back", async () => {
    const later = new Date(Date.now() + DAY);
    // A move as the pipeline leaves it after the yes, written straight in.
    const move = (summary: string, status: string, cancelUntil: Date | null) => ({
      userId,
      connectorId: "fake_sandbox",
      kind: "move_own_money",
      status,
      amountCents: 100,
      summary,
      steps: [],
      details: {},
      fingerprint: "f",
      idempotencyKey: crypto.randomUUID(),
      externalRef: `ext_${crypto.randomUUID()}`,
      cancelUntil,
      simulated: true,
      expiresAt: later,
    });
    await system().connectorAction.createMany({
      data: [
        move("In its hold", "approved", null),
        move("Sent, still open", "partner_pending", later),
        move("Done, window over", "succeeded", new Date(Date.now() - DAY)),
        move("Taken back", "cancelled", later),
      ],
    });
    for (const core of [undefined, ON]) {
      locks.core = core;
      const shown = await render();
      expect(shown).toContain("Cancel : In its hold");
      expect(shown).toContain("Cancel : Sent, still open");
      expect(shown).toContain("Done, window over");
      expect(shown).not.toContain("Cancel : Done, window over");
      expect(shown).toContain("Taken back");
      expect(shown).not.toContain("Cancel : Taken back");
    }
  });
});

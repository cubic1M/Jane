import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The moves on "Who can act on your account" (spec step 309, item 7): every move that still needs
// the person (waiting for their yes, in its hold, running or with the partner) is listed, however
// many newer ones there are, with the newest of the rest; newest first; only their own. Each says
// whether a cancel can still take it back, so the page offers Cancel only where it works.

vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});

import { db } from "@/lib/db";
import { systemDb } from "@/lib/system-db";
import { fakeSandbox } from "./__fixtures__/connectors";
import { removePeople, samplePerson } from "./__fixtures__/people";
import { listActions } from "./pipeline";
import { useConnectorsForTests } from "./registry";

const url = process.env.TEST_DATABASE_URL;
const system = () => systemDb("Test: writes moves for the settings page's list", db);
const MINUTE = 60 * 1000;
const NOW = new Date();
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE);

describe.runIf(url)("the moves the settings page lists", () => {
  const people: string[] = [];

  async function person() {
    const id = await samplePerson(db);
    people.push(id);
    return id;
  }
  // A move as the pipeline leaves it, written straight in: `minutes` old, in `status`.
  const move = (userId: string, status: string, minutes: number, over: object = {}) => ({
    userId,
    connectorId: "fake_sandbox",
    kind: "move_own_money",
    status,
    amountCents: 2500,
    summary: `${status} ${minutes}`,
    steps: [],
    details: {},
    fingerprint: "f",
    idempotencyKey: crypto.randomUUID(),
    expiresAt: new Date(NOW.getTime() + 60 * MINUTE),
    createdAt: ago(minutes),
    ...over,
  });

  afterEach(() => useConnectorsForTests(null));
  afterAll(() => removePeople(db, people));

  it("keeps every move that still needs the person, however many newer ones there are", async () => {
    const userId = await person();
    const other = await person();
    await system().connectorAction.createMany({
      data: [
        // The oldest rows: one of each status that's still open.
        move(userId, "awaiting_yes", 500),
        move(userId, "approved", 499),
        move(userId, "running", 498),
        move(userId, "partner_pending", 497),
        move(userId, "handed_off", 496),
        // Thirty newer ones that are over.
        ...Array.from({ length: 30 }, (_, i) => move(userId, "declined", 30 - i)),
        // Someone else's, newest of all.
        move(other, "awaiting_yes", 0),
      ],
    });
    const shown = await listActions(userId, { now: NOW });
    expect(shown.map((row) => row.summary)).toEqual([
      // The newest twenty that are over, newest first, then every open one.
      ...Array.from({ length: 20 }, (_, i) => `declined ${i + 1}`),
      "handed_off 496",
      "partner_pending 497",
      "running 498",
      "approved 499",
      "awaiting_yes 500",
    ]);
    expect(shown.find((row) => row.status === "awaiting_yes")).toMatchObject({
      amountCents: 2500,
      fingerprint: "f",
    });
  });

  it("counts a move too old to answer with the rest, so stale ones never crowd the list", async () => {
    const userId = await person();
    await system().connectorAction.createMany({
      data: [
        move(userId, "awaiting_yes", 900, { expiresAt: ago(1) }),
        ...Array.from({ length: 20 }, (_, i) => move(userId, "cancelled", 20 - i)),
      ],
    });
    const shown = await listActions(userId, { now: NOW });
    expect(shown).toHaveLength(20);
    expect(shown.every((row) => row.status === "cancelled")).toBe(true);
    // While it's among the newest it still shows, as before.
    expect(await listActions(userId, { now: NOW, take: 21 })).toHaveLength(21);
  });

  it("says which moves a cancel can still take back: before the run always, at the partner while it allows", async () => {
    const userId = await person();
    const later = new Date(NOW.getTime() + 60 * MINUTE);
    // A partner's reference is one move's alone (the table's unique index).
    const sent = (cancelUntil: Date | null = later) => ({
      externalRef: `ext_${crypto.randomUUID()}`,
      cancelUntil,
    });
    await system().connectorAction.createMany({
      data: [
        move(userId, "awaiting_yes", 12),
        move(userId, "approved", 11),
        move(userId, "running", 10),
        move(userId, "partner_pending", 9, sent()),
        move(userId, "succeeded", 8, sent()),
        // Its window is over, the partner gave none, or it never got a reference.
        move(userId, "succeeded", 7, sent(ago(1))),
        move(userId, "partner_pending", 6, sent(null)),
        move(userId, "partner_pending", 5, { cancelUntil: later }),
        // Taken back already, the person's own last step, or failed: nothing left to cancel.
        move(userId, "cancelled", 4, sent()),
        move(userId, "handed_off", 3, sent()),
        move(userId, "failed", 2, sent()),
      ],
    });
    const can = async () =>
      Object.fromEntries(
        (await listActions(userId, { now: NOW })).map((row) => [row.summary, row.cancellable]),
      );

    useConnectorsForTests([fakeSandbox().connector]);
    expect(await can()).toEqual({
      "awaiting_yes 12": true,
      "approved 11": true,
      "running 10": false,
      "partner_pending 9": true,
      "succeeded 8": true,
      "succeeded 7": false,
      "partner_pending 6": false,
      "partner_pending 5": false,
      "cancelled 4": false,
      "handed_off 3": false,
      "failed 2": false,
    });
    // The partner's reference stays in the pipeline: the page gets only the answer.
    for (const row of await listActions(userId, { now: NOW })) {
      expect(row).not.toHaveProperty("externalRef");
    }

    // An adapter that takes nothing back, or one that's gone: nothing at the partner, and a move
    // that hasn't run is still Jane's own to cancel.
    const before = { "awaiting_yes 12": true, "approved 11": true };
    const atPartner = { "partner_pending 9": false, "succeeded 8": false };
    useConnectorsForTests([fakeSandbox({ cancel: undefined }).connector]);
    expect(await can()).toMatchObject({ ...before, ...atPartner });
    useConnectorsForTests(null);
    expect(await can()).toMatchObject({ ...before, ...atPartner });
  });
});

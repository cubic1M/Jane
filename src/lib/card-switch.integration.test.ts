import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
// One made-up card type is silent in this test; the real list is untouched.
vi.mock("@/config/card-status", async (original) => {
  const real = await original<typeof import("@/config/card-status")>();
  return { ...real, isSilent: (id: string) => id === "zzcap:zzsilent" || real.isSilent(id) };
});

import { CARD_SWITCH_MIN_SHOWINGS } from "@/config/detection";
import {
  bringCardBack,
  cardsOff,
  cardsOffLine,
  evaluateCardSwitches,
  holdBack,
} from "./card-switch";
import { offeredToday } from "./suggestions";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-30T12:00:00Z");

describe.runIf(url)("a card type its people keep saying no to", () => {
  let client: PrismaClient;
  let userId: string;
  let trialId: string;
  const topic = `t${crypto.randomUUID().slice(0, 8)}`;
  const id = `zzcap:${topic}`;

  const outcome = (user: string, i: number, answer: string | null) => ({
    userId: user,
    suggestionKey: `zzcap:${topic}:${i}`,
    capability: "zzcap",
    topic,
    title: "A made-up card",
    firstShownAt: new Date(NOW.getTime() - i * 1000),
    lastShownAt: new Date(NOW.getTime() - i * 1000),
    expectedCents: 1000,
    worthKind: "saves",
    confidencePercent: 70,
    answer,
  });

  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    userId = (
      await client.user.create({ data: { email: `sw-${crypto.randomUUID()}@example.com` } })
    ).id;
    trialId = (
      await client.user.create({
        data: {
          id: `trial_${crypto.randomUUID()}`,
          email: `swt-${crypto.randomUUID()}@example.com`,
        },
      })
    ).id;
  });
  afterAll(async () => {
    await client.opsSwitch.deleteMany({ where: { name: `card_off:${id}` } });
    await client.user.deleteMany({ where: { id: { in: [userId, trialId] } } });
    await client.$disconnect();
  });

  it("is left alone while trial people are the only ones saying no", async () => {
    await client.suggestionOutcome.createMany({
      data: Array.from({ length: CARD_SWITCH_MIN_SHOWINGS }, (_, i) => outcome(trialId, i, "no")),
    });
    expect((await evaluateCardSwitches({ client, now: NOW })).switchedOff).not.toContain(id);
    await client.suggestionOutcome.deleteMany({ where: { userId: trialId } });
  });

  it("switches itself off once most of its showings are a no, and says so once", async () => {
    await client.suggestionOutcome.createMany({
      data: Array.from({ length: CARD_SWITCH_MIN_SHOWINGS }, (_, i) => outcome(userId, i, "no")),
    });
    const mine = { kind: "card_switched_off", code: `ZZCAP_${topic.toUpperCase()}` };
    expect(await client.opsEvent.count({ where: mine })).toBe(0);
    expect((await evaluateCardSwitches({ client, now: NOW })).switchedOff).toContain(id);
    expect((await cardsOff(client)).has(id)).toBe(true);
    expect(await cardsOffLine(client)).toContain(id);
    expect(await client.opsEvent.count({ where: mine })).toBe(1);
    // The next night it is already off: no second alert.
    expect((await evaluateCardSwitches({ client, now: NOW })).switchedOff).not.toContain(id);
    expect(await client.opsEvent.count({ where: mine })).toBe(1);
  });

  it("is not switched off again by the same old answers once its row is set off", async () => {
    await bringCardBack(id, { client, now: new Date(NOW.getTime() + 60_000) });
    expect((await cardsOff(client)).has(id)).toBe(false);
    expect((await evaluateCardSwitches({ client, now: NOW })).switchedOff).not.toContain(id);
    expect((await cardsOff(client)).has(id)).toBe(false);
    await client.opsSwitch.update({ where: { name: `card_off:${id}` }, data: { on: true } });
  });

  it("is not offered today even if tonight's scan chose it before the switch", async () => {
    const row = (suffix: string, cap: string, top: string) => ({
      userId,
      key: `${cap}:${top}${suffix}`,
      capability: cap,
      topic: top,
      title: "A made-up card",
      worthCents: 1000,
      worthKind: "saves",
      confidencePercent: 70,
      confidenceReason: "seen",
      urgency: "soon",
      why: "Because.",
      actionLabel: "See",
      actionHref: "/home",
      status: "selected",
      selectedOn: new Date("2026-11-30T00:00:00Z"),
    });
    await client.suggestion.createMany({
      data: [row("", "zzcap", topic), row("", "zzcap", "other")],
    });
    const offered = await offeredToday(userId, { client, now: NOW });
    expect(offered.map((o) => o.topic)).toEqual(["other"]);
    await client.suggestion.deleteMany({ where: { userId } });
  });

  it("is held back by the scans, and comes back when its row is deleted", async () => {
    const cards = [
      { capability: "zzcap", topic },
      { capability: "zzcap", topic: "other" },
    ];
    const idOf = (c: { capability: string; topic: string }) => `${c.capability}:${c.topic}`;
    const held = await holdBack(cards, idOf, await cardsOff(client), { client, now: NOW });
    expect(held.map((c) => c.topic)).toEqual(["other"]);
    await client.opsSwitch.deleteMany({ where: { name: `card_off:${id}` } });
    const back = await holdBack(cards, idOf, await cardsOff(client), { client, now: NOW });
    expect(back.map((c) => c.topic)).toEqual([topic, "other"]);
  });
});

describe.runIf(url)("a card type registered as silent", () => {
  it("is computed and counted by its type only, and not shown", async () => {
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const before = await client.opsEvent.count({
      where: { kind: "card_silent", code: "ZZCAP_ZZSILENT" },
    });
    const cards = [{ id: "zzcap:zzsilent" }, { id: "zzcap:live" }];
    const shown = await holdBack(cards, (c) => c.id, new Set(), { client, now: NOW });
    expect(shown.map((c) => c.id)).toEqual(["zzcap:live"]);
    expect(
      await client.opsEvent.count({ where: { kind: "card_silent", code: "ZZCAP_ZZSILENT" } }),
    ).toBe(before + 1);
    await client.$disconnect();
  });
});

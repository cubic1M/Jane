import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
// One made-up card type is silent in this test; the real list is untouched.
vi.mock("@/config/card-status", async (original) => {
  const real = await original<typeof import("@/config/card-status")>();
  return { ...real, isSilent: (id: string) => id === "zzcap:zzsilent" || real.isSilent(id) };
});

import { AUTO_OFF_SIGNAL, CARD_SWITCH_MIN_SHOWINGS } from "@/config/detection";
import { cardsFlagLine, cardsOff, clearCardFlag, evaluateCardFlags, holdBack } from "./card-switch";
import { offeredToday } from "./suggestions";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-30T12:00:00Z");

describe.runIf(url)("a card type most people say no to", () => {
  let client: PrismaClient;
  let userId: string;
  let trialId: string;
  const topic = `t${crypto.randomUUID().slice(0, 8)}`;
  const id = `zzcap:${topic}`;
  const mine = { kind: "card_flagged", code: `ZZCAP_${topic.toUpperCase()}` };
  const idOf = (c: { capability: string; topic: string }) => `${c.capability}:${c.topic}`;
  const cards = [
    { capability: "zzcap", topic },
    { capability: "zzcap", topic: "other" },
  ];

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
    await client.opsSwitch.deleteMany({
      where: { name: { in: [`card_flag:${id}`, `card_off:${id}`] } },
    });
    await client.user.deleteMany({ where: { id: { in: [userId, trialId] } } });
    await client.$disconnect();
  });

  it("is not switched off by itself: that needs a real this-is-wrong answer, which cards do not have", () => {
    expect(AUTO_OFF_SIGNAL).toBe("none");
  });

  it("is not flagged while trial people are the only ones saying no", async () => {
    await client.suggestionOutcome.createMany({
      data: Array.from({ length: CARD_SWITCH_MIN_SHOWINGS }, (_, i) => outcome(trialId, i, "no")),
    });
    expect((await evaluateCardFlags({ client, now: NOW })).flagged).not.toContain(id);
    await client.suggestionOutcome.deleteMany({ where: { userId: trialId } });
  });

  it("is flagged once most of its showings are a no, with one alert, and STILL shown", async () => {
    await client.suggestionOutcome.createMany({
      data: Array.from({ length: CARD_SWITCH_MIN_SHOWINGS }, (_, i) => outcome(userId, i, "no")),
    });
    expect(await client.opsEvent.count({ where: mine })).toBe(0);
    expect((await evaluateCardFlags({ client, now: NOW })).flagged).toContain(id);
    expect(await client.opsEvent.count({ where: mine })).toBe(1);
    expect(await cardsFlagLine(client)).toContain(id);
    // Nothing is held back by a flag: no switch row, and the scans return the type.
    expect((await cardsOff(client)).has(id)).toBe(false);
    const shown = await holdBack(cards, idOf, await cardsOff(client), { client, now: NOW });
    expect(shown.map((c) => c.topic)).toEqual([topic, "other"]);
    // The next night it is already flagged: no second alert.
    expect((await evaluateCardFlags({ client, now: NOW })).flagged).not.toContain(id);
    expect(await client.opsEvent.count({ where: mine })).toBe(1);
  });

  it("is not flagged again by the same old answers once the team has cleared it", async () => {
    await clearCardFlag(id, { client, now: new Date(NOW.getTime() + 60_000) });
    expect((await evaluateCardFlags({ client, now: NOW })).flagged).not.toContain(id);
    expect(await client.opsEvent.count({ where: mine })).toBe(1);
  });

  it("is held back by a row a person sets, in the scans and in what is offered today", async () => {
    await client.opsSwitch.create({
      data: {
        name: `card_off:${id}`,
        on: true,
        setBy: "founder",
        trigger: "read the flag",
        setAt: NOW,
      },
    });
    expect((await cardsOff(client)).has(id)).toBe(true);
    const held = await holdBack(cards, idOf, await cardsOff(client), { client, now: NOW });
    expect(held.map((c) => c.topic)).toEqual(["other"]);
    const row = (top: string) => ({
      userId,
      key: `zzcap:${top}`,
      capability: "zzcap",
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
    await client.suggestion.createMany({ data: [row(topic), row("other")] });
    expect((await offeredToday(userId, { client, now: NOW })).map((o) => o.topic)).toEqual([
      "other",
    ]);
    await client.suggestion.deleteMany({ where: { userId } });
    await client.opsSwitch.deleteMany({ where: { name: `card_off:${id}` } });
    const back = await holdBack(cards, idOf, await cardsOff(client), { client, now: NOW });
    expect(back.map((c) => c.topic)).toEqual([topic, "other"]);
  });
});

describe.runIf(url)("a card type registered as silent", () => {
  it("is computed and counted by its type only, and not shown", async () => {
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const where = { kind: "card_silent", code: "ZZCAP_ZZSILENT" };
    const before = await client.opsEvent.count({ where });
    const cards = [{ id: "zzcap:zzsilent" }, { id: "zzcap:live" }];
    const shown = await holdBack(cards, (c) => c.id, new Set(), { client, now: NOW });
    expect(shown.map((c) => c.id)).toEqual(["zzcap:live"]);
    expect(await client.opsEvent.count({ where })).toBe(before + 1);
    await client.$disconnect();
  });
});

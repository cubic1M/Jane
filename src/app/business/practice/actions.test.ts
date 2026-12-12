import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hit: vi.fn(),
  startPractice: vi.fn(),
  playNext: vi.fn(),
  playToEnd: vi.fn(),
  answerOffer: vi.fn(),
  ownedPractice: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/rate-limit", () => ({ hit: mocks.hit }));
vi.mock("@/lib/practice/engine/start", () => ({ startPractice: mocks.startPractice }));
vi.mock("@/lib/practice/engine/clock", () => ({
  playNext: mocks.playNext,
  playToEnd: mocks.playToEnd,
}));
vi.mock("@/lib/practice/engine/owner", () => ({
  answerOffer: mocks.answerOffer,
  ownedPractice: mocks.ownedPractice,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import { STATEMENT_TRIAL_ID_PREFIX } from "@/config/trial";
import { answerPractice, nextStep, playAll, startPracticeCase } from "./actions";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const GOOD = { bill: "bill_1", desk: "summit", target: "75.00", accept: "$90" };
const ID = "trial_practice_0123456789ab_0123456789abcdef01234567";

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  vi.stubEnv("BUSINESS", "1");
  mocks.requireUser.mockResolvedValue({ id: "user_1" });
  mocks.hit.mockResolvedValue({ ok: true });
  mocks.ownedPractice.mockResolvedValue(ID);
});

describe("while the bill check is off", () => {
  it.each([
    ["startPracticeCase", () => startPracticeCase(null, form(GOOD))],
    ["nextStep", () => nextStep(ID)],
    ["playAll", () => playAll(ID)],
    ["answerPractice", () => answerPractice(ID, true)],
  ])("%s is a 404 and does nothing", async (_, call) => {
    vi.stubEnv("BUSINESS", "");
    await expect(call()).rejects.toThrow("NOT_FOUND");
    expect(mocks.startPractice).not.toHaveBeenCalled();
    expect(mocks.playNext).not.toHaveBeenCalled();
    expect(mocks.playToEnd).not.toHaveBeenCalled();
    expect(mocks.answerOffer).not.toHaveBeenCalled();
  });
});

describe("startPracticeCase", () => {
  it("starts the case for the signed-in person, with prices in cents, and goes to its page", async () => {
    mocks.startPractice.mockResolvedValue({ ok: true, practiceId: ID, actionId: "a1" });
    await expect(startPracticeCase(null, form(GOOD))).rejects.toThrow(
      `REDIRECT /business/practice/${ID}`,
    );
    expect(mocks.startPractice).toHaveBeenCalledWith("user_1", {
      billId: "bill_1",
      desk: "summit",
      targetCents: 7500,
      acceptCents: 9000,
    });
    expect(mocks.hit).toHaveBeenCalledWith("practiceStart", "user_1");
  });

  it("passes a price that isn't dollars on as nothing, for the rules to refuse in words", async () => {
    mocks.startPractice.mockResolvedValue({
      ok: false,
      why: "Enter both prices as dollars and cents.",
    });
    const state = await startPracticeCase(null, form({ ...GOOD, target: "lots" }));
    expect(state).toEqual({ ok: false, message: "Enter both prices as dollars and cents." });
    expect(mocks.startPractice.mock.calls[0]![1]).toMatchObject({ targetCents: null });
  });

  it("is limited, and says so without starting anything", async () => {
    mocks.hit.mockResolvedValue({ ok: false });
    const state = await startPracticeCase(null, form(GOOD));
    expect(state?.ok).toBe(false);
    expect(state?.message).toMatch(/lot of practice/);
    expect(mocks.startPractice).not.toHaveBeenCalled();
  });

  it("is not for someone trying Jane with their own statement", async () => {
    mocks.requireUser.mockResolvedValue({ id: `${STATEMENT_TRIAL_ID_PREFIX}abc` });
    const state = await startPracticeCase(null, form(GOOD));
    expect(state?.ok).toBe(false);
    expect(mocks.startPractice).not.toHaveBeenCalled();
  });
});

describe("playing and answering", () => {
  it("each checks the case is the signed-in person's first: someone else's is a missing one", async () => {
    mocks.ownedPractice.mockResolvedValue(null);
    for (const call of [() => nextStep(ID), () => playAll(ID), () => answerPractice(ID, true)]) {
      await expect(call()).rejects.toThrow("NOT_FOUND");
    }
    expect(mocks.ownedPractice).toHaveBeenCalledWith("user_1", ID);
    expect(mocks.hit).not.toHaveBeenCalled();
    expect(mocks.playNext).not.toHaveBeenCalled();
    expect(mocks.playToEnd).not.toHaveBeenCalled();
    expect(mocks.answerOffer).not.toHaveBeenCalled();
  });

  it("play a step, play to the end, and answer, then show the case's page", async () => {
    await expect(nextStep(ID)).rejects.toThrow(`REDIRECT /business/practice/${ID}`);
    expect(mocks.playNext).toHaveBeenCalledWith("user_1", ID);
    await expect(playAll(ID)).rejects.toThrow(`REDIRECT /business/practice/${ID}`);
    expect(mocks.playToEnd).toHaveBeenCalledWith("user_1", ID);
    await expect(answerPractice(ID, false)).rejects.toThrow(`REDIRECT /business/practice/${ID}`);
    expect(mocks.answerOffer).toHaveBeenCalledWith("user_1", ID, false);
    expect(mocks.hit).toHaveBeenCalledWith("practicePlay", "user_1");
  });

  it("are limited, and do nothing past it", async () => {
    mocks.hit.mockResolvedValue({ ok: false });
    await expect(nextStep(ID)).rejects.toThrow(`REDIRECT /business/practice/${ID}?slow=1`);
    await expect(playAll(ID)).rejects.toThrow("?slow=1");
    await expect(answerPractice(ID, true)).rejects.toThrow("?slow=1");
    expect(mocks.playNext).not.toHaveBeenCalled();
    expect(mocks.playToEnd).not.toHaveBeenCalled();
    expect(mocks.answerOffer).not.toHaveBeenCalled();
  });
});

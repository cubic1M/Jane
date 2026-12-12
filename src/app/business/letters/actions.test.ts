import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hit: vi.fn(),
  prepareLetter: vi.fn(),
  signLetter: vi.fn(),
  endLetter: vi.fn(),
  noteLetterRefused: vi.fn(),
  noteLetterViewed: vi.fn(),
  trackQuietly: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/rate-limit", () => ({ hit: mocks.hit }));
vi.mock("@/lib/track-quietly", () => ({ trackQuietly: mocks.trackQuietly }));
vi.mock("@/lib/letters/sign", () => ({
  prepareLetter: mocks.prepareLetter,
  signLetter: mocks.signLetter,
  endLetter: mocks.endLetter,
}));
vi.mock("@/lib/letters/view", () => ({
  noteLetterRefused: mocks.noteLetterRefused,
  noteLetterViewed: mocks.noteLetterViewed,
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

import { endLetterNow, letterStep, letterViewed } from "./actions";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const PREVIEW = {
  bill: "bill_1",
  businessName: "Springfield Dental LLC",
  businessAddress: "12 Elm St",
  accountNumber: "8812 4470 0931",
  signerName: "Pat Owner",
  signerTitle: "Owner",
  phone: "415-555-0100",
  email: "pat@example.com",
  intent: "preview",
};
const SIGN = {
  ...PREVIEW,
  intent: "sign",
  authorised: "on",
  esign: "on",
  signature: "Pat Owner",
  seen: "abc",
};
const REFUSAL = {
  ok: false,
  code: "wrong_account",
  message: "That is not the account number on this bill.",
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  vi.stubEnv("BUSINESS", "1");
  mocks.requireUser.mockResolvedValue({ id: "user_1" });
  mocks.hit.mockResolvedValue({ ok: true });
});

describe("while the bill check is off", () => {
  it.each([
    ["letterStep", () => letterStep(null, form(PREVIEW))],
    ["endLetterNow", () => endLetterNow("l1")],
    ["letterViewed", () => letterViewed("l1")],
  ])("%s is a 404 and does nothing", async (_, call) => {
    vi.stubEnv("BUSINESS", "");
    await expect(call()).rejects.toThrow("NOT_FOUND");
    expect(mocks.prepareLetter).not.toHaveBeenCalled();
    expect(mocks.signLetter).not.toHaveBeenCalled();
    expect(mocks.endLetter).not.toHaveBeenCalled();
  });
});

describe("a sample, practice or statement-trial person", () => {
  it.each(["trial_abc", "trial_practice_0123456789ab_0123456789abcdef01234567", "trial_own_x"])(
    "%s may neither read, sign nor end a letter",
    async (id) => {
      mocks.requireUser.mockResolvedValue({ id });
      expect(await letterStep(null, form(PREVIEW))).toEqual({
        ok: false,
        message: "Letters are not available here.",
      });
      expect(await letterStep(null, form(SIGN))).toMatchObject({ ok: false });
      await expect(endLetterNow("l1")).rejects.toThrow("NOT_FOUND");
      expect(mocks.prepareLetter).not.toHaveBeenCalled();
      expect(mocks.signLetter).not.toHaveBeenCalled();
      expect(mocks.endLetter).not.toHaveBeenCalled();
    },
  );
});

describe("letterStep", () => {
  it("shows the whole letter and the hash to sign, on a preview", async () => {
    mocks.prepareLetter.mockResolvedValue({
      ok: true,
      shown: "THE LETTER",
      seen: "h",
      vendorKey: "comcast",
    });
    expect(await letterStep(null, form(PREVIEW))).toEqual({
      ok: true,
      shown: "THE LETTER",
      seen: "h",
    });
    expect(mocks.prepareLetter).toHaveBeenCalledWith(
      "user_1",
      expect.objectContaining({ intent: "preview", billId: "bill_1" }),
    );
    expect(mocks.signLetter).not.toHaveBeenCalled();
    expect(mocks.trackQuietly).toHaveBeenCalledWith("user_1", "business_letter_started", {
      vendor_key: "comcast",
    });
  });

  it("says nothing of the typed number when the number is wrong, and records only the reason", async () => {
    mocks.prepareLetter.mockResolvedValue(REFUSAL);
    const result = await letterStep(null, form(PREVIEW));
    expect(result).toEqual({ ok: false, message: REFUSAL.message });
    expect(JSON.stringify(result)).not.toContain("4470");
    expect(mocks.noteLetterRefused).toHaveBeenCalledWith("user_1", "bill_1", "wrong_account");
    expect(JSON.stringify(mocks.noteLetterRefused.mock.calls)).not.toContain("4470");
  });

  it("is a missing bill, not a message, when the bill is not theirs", async () => {
    mocks.prepareLetter.mockResolvedValue({ ok: false, code: "no_bill", message: "x" });
    await expect(letterStep(null, form(PREVIEW))).rejects.toThrow("NOT_FOUND");
    mocks.signLetter.mockResolvedValue({ ok: false, code: "no_bill", message: "x" });
    await expect(letterStep(null, form(SIGN))).rejects.toThrow("NOT_FOUND");
  });

  it("signs and goes to the letter, and to the standing one when there is one already", async () => {
    mocks.signLetter.mockResolvedValue({ ok: true, id: "letter_9" });
    await expect(letterStep(null, form(SIGN))).rejects.toThrow(
      "REDIRECT /business/letters/letter_9",
    );
    mocks.signLetter.mockResolvedValue({
      ok: false,
      code: "already_valid",
      message: "m",
      letterId: "letter_1",
    });
    await expect(letterStep(null, form(SIGN))).rejects.toThrow(
      "REDIRECT /business/letters/letter_1",
    );
  });

  it("refuses a form that is not complete, before anything is looked up", async () => {
    expect(await letterStep(null, form({ ...SIGN, signature: "Someone Else" }))).toMatchObject({
      ok: false,
    });
    expect(await letterStep(null, form({ ...PREVIEW, phone: "1" }))).toMatchObject({ ok: false });
    expect(mocks.prepareLetter).not.toHaveBeenCalled();
    expect(mocks.signLetter).not.toHaveBeenCalled();
  });

  it("is limited: a person who tries too often is told to wait, and nothing is checked", async () => {
    mocks.hit.mockResolvedValue({ ok: false });
    const result = await letterStep(null, form(PREVIEW));
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining("Try again in an hour"),
    });
    expect(mocks.hit).toHaveBeenCalledWith("letterTry", "user_1");
    expect(mocks.prepareLetter).not.toHaveBeenCalled();
  });
});

describe("endLetterNow", () => {
  it("ends the person's own letter and shows it", async () => {
    mocks.endLetter.mockResolvedValue({ ok: true, already: false });
    await expect(endLetterNow("l1")).rejects.toThrow("REDIRECT /business/letters/l1");
    expect(mocks.endLetter).toHaveBeenCalledWith("user_1", "l1");
  });

  it("is a missing letter when it is not theirs", async () => {
    mocks.endLetter.mockResolvedValue({ ok: false });
    await expect(endLetterNow("l1")).rejects.toThrow("NOT_FOUND");
  });

  it("is limited", async () => {
    mocks.hit.mockResolvedValue({ ok: false });
    await expect(endLetterNow("l1")).rejects.toThrow("REDIRECT /business/letters/l1?slow=1");
    expect(mocks.hit).toHaveBeenCalledWith("letterEnd", "user_1");
    expect(mocks.endLetter).not.toHaveBeenCalled();
  });
});

describe("letterViewed", () => {
  it("records that the person's own letter was opened", async () => {
    await letterViewed("l1");
    expect(mocks.noteLetterViewed).toHaveBeenCalledWith("user_1", "l1");
  });
});

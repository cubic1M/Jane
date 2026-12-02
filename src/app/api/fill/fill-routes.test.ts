import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RATE_LIMITS } from "@/config/rate-limits";
import { TERMS_VERSION } from "@/config/legal";

// The two fill routes without a database: who may call them, what they refuse, that a flood is
// stopped before any work, and that nothing a person typed reaches a log.

const mocks = vi.hoisted(() => ({
  answer: vi.fn(),
  event: vi.fn(),
  limit: vi.fn(),
  user: vi.fn(),
  log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), json: vi.fn(), dev: vi.fn() },
}));
vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/lib/rate-limit", () => ({ limitOrNull: mocks.limit }));
vi.mock("@/lib/log", () => ({ log: mocks.log }));
vi.mock("@/lib/prefill/answer", () => ({ answerBlank: mocks.answer }));
vi.mock("@/lib/prefill/event", async (original) => ({
  ...(await original<typeof import("@/lib/prefill/event")>()),
  recordFillEvent: mocks.event,
}));

import { POST as answer } from "./answer/route";
import { POST as event } from "./event/route";

const signedIn = { id: "u1", termsVersion: TERMS_VERSION };
const post = (body: unknown, raw = false) =>
  new Request("http://localhost/api/fill", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw ? String(body) : JSON.stringify(body),
  });
const good = {
  entry: "cancel-subscription-email",
  ref: "abc123",
  blank: "to",
  value: "a@b.example",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(signedIn);
  mocks.limit.mockResolvedValue(null);
});

describe("POST /api/fill/answer", () => {
  it("is for a signed-in person who has accepted the Terms", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await answer(post(good))).status).toBe(401);
    mocks.user.mockResolvedValue({ id: "u1", termsVersion: null });
    expect((await answer(post(good))).status).toBe(403);
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  it("stops a flood before reading anything: the limit is counted per person", async () => {
    // A counter like the real one: the first `limit` pass, the rest are refused.
    let count = 0;
    mocks.limit.mockImplementation(async (name: string, subject: string) => {
      expect([name, subject]).toEqual(["fillAnswers", "u1"]);
      return ++count > RATE_LIMITS.fillAnswers.limit ? new Response("{}", { status: 429 }) : null;
    });
    mocks.answer.mockResolvedValue({ ok: false, status: 404, error: "Not found." });
    const statuses: number[] = [];
    for (let i = 0; i < RATE_LIMITS.fillAnswers.limit + 25; i += 1) {
      statuses.push((await answer(post(good))).status);
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(25);
    expect(mocks.answer).toHaveBeenCalledTimes(RATE_LIMITS.fillAnswers.limit);
  });

  it("refuses a body that is too long, not JSON, or not shaped like an answer", async () => {
    expect((await answer(post("x".repeat(5000), true))).status).toBe(413);
    expect((await answer(post("{not json", true))).status).toBe(400);
    for (const bad of [
      null,
      [],
      { ...good, entry: "A Bad Entry!" },
      { ...good, ref: "../../etc" },
      { ...good, ref: "x".repeat(65) },
      { ...good, blank: "TO" },
      { ...good, value: 5 },
      { ...good, applied: "nope" },
      { ...good, applied: [{ blank: "to" }] },
    ]) {
      expect((await answer(post(bad))).status).toBe(400);
    }
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  it("passes exactly the entry, the ref, the blank, the value and earlier answers: no subject from the client", async () => {
    mocks.answer.mockResolvedValue({ ok: true, view: { entryId: "x" }, kept: true, note: null });
    const response = await answer(
      post({
        ...good,
        subject: "someone-elses-merchant",
        userId: "u2",
        key: "contact.full_name",
        applied: [{ blank: "holder", value: "Priya Raman" }],
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.answer).toHaveBeenCalledWith("u1", {
      entry: good.entry,
      ref: good.ref,
      blank: good.blank,
      value: good.value,
      applied: [{ blank: "holder", value: "Priya Raman" }],
    });
    expect(await response.json()).toEqual({ view: { entryId: "x" }, kept: true, note: null });
  });

  it("says another person's ref and a made-up one the same way, and a refused value with its reason", async () => {
    mocks.answer.mockResolvedValue({ ok: false, status: 404, error: "Not found." });
    const gone = await answer(post(good));
    expect([gone.status, await gone.json()]).toEqual([404, { error: "Not found." }]);
    mocks.answer.mockResolvedValue({
      ok: false,
      status: 400,
      error: "Enter one email address, like priya@example.com.",
    });
    const refused = await answer(post({ ...good, value: "a@b.com?cc=x@y.com" }));
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).not.toContain("cc=x");
  });

  it("logs a failure by its kind and never the body", async () => {
    mocks.answer.mockRejectedValue(
      new Error(`Invalid prisma call: value "${good.value}" for ref ${good.ref}`),
    );
    const response = await answer(post(good));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "That wasn't saved. Try again." });
    const logged = JSON.stringify(Object.values(mocks.log).flatMap((fn) => fn.mock.calls));
    for (const word of [good.value, good.ref, "prisma", "Invalid"])
      expect(logged).not.toContain(word);
  });
});

describe("POST /api/fill/event", () => {
  const ok = { entry: good.entry, ref: good.ref, action: "copied" };

  it("is for a signed-in person, counted per person", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await event(post(ok))).status).toBe(401);
    mocks.user.mockResolvedValue(signedIn);
    mocks.event.mockResolvedValue(true);
    expect((await event(post(ok))).status).toBe(200);
    expect(mocks.limit).toHaveBeenCalledWith("fillEvents", "u1");
    mocks.limit.mockResolvedValue(new Response("{}", { status: 429 }));
    expect((await event(post(ok))).status).toBe(429);
    expect(mocks.event).toHaveBeenCalledTimes(1);
  });

  it("waits for the current Terms, as the answer route does", async () => {
    mocks.user.mockResolvedValue({ id: "u1", termsVersion: null });
    mocks.event.mockResolvedValue(true);
    const response = await event(post(ok));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Accept the Terms first." });
    expect(mocks.event).not.toHaveBeenCalled();
  });

  it("takes only a known action and a plain ref, and passes nothing else on", async () => {
    mocks.event.mockResolvedValue(true);
    for (const bad of [
      { ...ok, action: "sent" },
      { ...ok, action: "send" },
      { ...ok, ref: "a b" },
      { ...ok, entry: "../x" },
      { entry: ok.entry },
    ]) {
      expect((await event(post(bad))).status).toBe(400);
    }
    expect(
      (await event(post({ ...ok, value: "secret@example.com", counts: { filled: 99 } }))).status,
    ).toBe(200);
    expect(mocks.event).toHaveBeenCalledWith("u1", ok);
  });

  it("is a 404 for another person's ref or a made-up one", async () => {
    mocks.event.mockResolvedValue(false);
    expect((await event(post(ok))).status).toBe(404);
  });
});

describe("the fill code never logs what a person typed", () => {
  // A text scan, like the other guards on the record: a guard against accident. Every call to the
  // logger in the fill routes and the code behind them names no body, ref, entry, value or input.
  const files = [
    "src/app/api/fill/answer/route.ts",
    "src/app/api/fill/event/route.ts",
    "src/lib/prefill/answer.ts",
    "src/lib/prefill/event.ts",
    "src/lib/prefill/view.ts",
    "src/lib/prefill/load/sheet.ts",
    "src/app/fill/[entry]/[ref]/fill-body.tsx",
  ];
  // The arguments of every logger call in a source.
  const logCalls = (source: string) =>
    [...source.matchAll(/\blog\.(?:error|warn|info|json|dev)\(([\s\S]*?)\);/g)].map((m) => m[1]);
  const leaks = (args: string) =>
    /\b(?:body|text|input|value|ref|entry|blank|applied|request)\b(?!\s*:)/.test(args) ||
    // What is logged is a code or an error's name, never `String(error)` or its message.
    /String\(error\)|error\.message|\.stack/.test(args);

  it("the scan catches a body, a ref or an error's message in a log call", () => {
    expect(logCalls('log.error("x", { body });').some(leaks)).toBe(true);
    expect(logCalls('log.warn("x", { ref: input.ref });').some(leaks)).toBe(true);
    expect(logCalls('log.error("x", { error: String(error) });').some(leaks)).toBe(true);
    expect(logCalls('log.error("x", { code: error.code });').some(leaks)).toBe(false);
  });

  it.each(files)("%s", (file) => {
    expect(logCalls(readFileSync(file, "utf8")).filter(leaks)).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  limitOrNull: vi.fn(async () => null),
  clientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/join/consent", () => ({ recordJoinConsents: vi.fn(), joinStatus: vi.fn() }));
vi.mock("@/lib/terms", () => ({ acceptTerms: vi.fn() }));

import { TERMS_VERSION } from "@/config/legal";
import { joinStatus, recordJoinConsents } from "@/lib/join/consent";
import { SHOWN_WORDING } from "@/lib/join/request";
import { limitOrNull } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";
import { acceptTerms } from "@/lib/terms";
import { GET, POST } from "./route";

const good = {
  phone: "(650) 555-0123",
  contact: true,
  texts: true,
  wording: SHOWN_WORDING,
  account: "sam@example.test",
};

const post = (body: unknown = good) =>
  POST(
    new Request("https://x.test/api/join/consent", {
      method: "POST",
      headers: { "user-agent": "Phone" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const signedIn = (over: object = {}) =>
  vi.mocked(getCurrentUser).mockResolvedValue({
    id: "u1",
    email: "sam@example.test",
    termsVersion: TERMS_VERSION,
    ...over,
  } as never);

describe("POST /api/join/consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("saves the number as E.164 with where the yes came from", async () => {
    const response = await post();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(recordJoinConsents).toHaveBeenCalledWith("u1", "+16505550123", {
      ip: "203.0.113.9",
      userAgent: "Phone",
    });
  });

  // The tab was opened as one person; the browser is signed in as another by the time it is sent.
  it.each([
    ["another account's page", "someone-else@example.test"],
    ["a send that doesn't say whose page it is", undefined],
  ])("saves nothing from %s", async (_, account) => {
    const response = await post({ ...good, account });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("Reload the page");
    expect(recordJoinConsents).not.toHaveBeenCalled();
    expect(acceptTerms).not.toHaveBeenCalled();
  });

  it("is a 404 in production, before anyone is looked up", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
    expect((await post()).status).toBe(404);
    expect(getCurrentUser).not.toHaveBeenCalled();
    expect(recordJoinConsents).not.toHaveBeenCalled();
  });

  it("asks who is there", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await post()).status).toBe(401);
    expect(recordJoinConsents).not.toHaveBeenCalled();
  });

  it("saves nothing for a sample person", async () => {
    signedIn({ id: "trial_abc" });
    expect((await post()).status).toBe(403);
    expect(recordJoinConsents).not.toHaveBeenCalled();
  });

  it("records the Terms the page showed, after the boxes and before it answers", async () => {
    signedIn({ termsVersion: null });
    const order: string[] = [];
    vi.mocked(recordJoinConsents).mockImplementationOnce(async () => void order.push("boxes"));
    vi.mocked(acceptTerms).mockImplementationOnce(async () => void order.push("terms"));
    expect((await post()).status).toBe(201);
    expect(order).toEqual(["boxes", "terms"]);
    expect(acceptTerms).toHaveBeenCalledWith("u1", { via: "join" });
  });

  it("keeps the earlier record for someone already on today's Terms", async () => {
    expect((await post()).status).toBe(201);
    expect(acceptTerms).not.toHaveBeenCalled();
  });

  it("fails, so no bank link starts, when the Terms can't be recorded", async () => {
    signedIn({ termsVersion: null });
    vi.mocked(acceptTerms).mockRejectedValueOnce(new Error("down"));
    await expect(post()).rejects.toThrow("down");
  });

  it("is limited per person", async () => {
    vi.mocked(limitOrNull).mockResolvedValueOnce(new Response(null, { status: 429 }) as never);
    expect((await post()).status).toBe(429);
    expect(limitOrNull).toHaveBeenCalledWith("join", "u1");
    expect(recordJoinConsents).not.toHaveBeenCalled();
  });

  it.each([
    ["one box", { ...good, texts: false }, 400],
    ["the other box", { ...good, contact: false }, 400],
    ["a bad number", { ...good, phone: "12345" }, 400],
    ["old wording", { ...good, wording: "old" }, 409],
    ["no JSON", "{", 400],
  ])("saves nothing with %s", async (_, body, status) => {
    signedIn({ termsVersion: null });
    expect((await post(body)).status).toBe(status);
    expect(recordJoinConsents).not.toHaveBeenCalled();
    expect(acceptTerms).not.toHaveBeenCalled();
  });

  it("writes nothing to the log, and never answers with the number", async () => {
    const written: unknown[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void written.push(args));
    }
    const refused = await post({ ...good, contact: false });
    const saved = await post();
    expect(written).toEqual([]);
    expect((await refused.text()) + (await saved.text())).not.toContain("650");
  });
});

describe("GET /api/join/consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn();
    vi.mocked(joinStatus).mockResolvedValue({
      consented: true,
      phone: "+16505550123",
      bankLinked: true,
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("tells the signed-in person their own stored number, kept nowhere on the way", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ phone: "+16505550123", finished: true });
    expect(joinStatus).toHaveBeenCalledWith("u1");
  });

  it("isn't finished without today's Terms", async () => {
    signedIn({ termsVersion: "2020-01-01" });
    expect(await (await GET()).json()).toEqual({ phone: "+16505550123", finished: false });
  });

  it.each([
    ["signed out", null, 401],
    ["a sample person", { id: "trial_abc" }, 403],
  ])("tells %s nothing", async (_, user, status) => {
    vi.mocked(getCurrentUser).mockResolvedValue(user as never);
    expect((await GET()).status).toBe(status);
    expect(joinStatus).not.toHaveBeenCalled();
  });

  it("is a 404 in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
    expect((await GET()).status).toBe(404);
    expect(getCurrentUser).not.toHaveBeenCalled();
  });
});

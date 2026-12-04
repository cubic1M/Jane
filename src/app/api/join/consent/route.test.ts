import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  limitOrNull: vi.fn(async () => null),
  clientIp: () => "203.0.113.9",
}));
vi.mock("@/lib/join/consent", () => ({ recordJoinConsents: vi.fn() }));

import { TERMS_VERSION } from "@/config/legal";
import { recordJoinConsents } from "@/lib/join/consent";
import { SHOWN_WORDING } from "@/lib/join/request";
import { limitOrNull } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";
import { POST } from "./route";

const good = { phone: "(650) 555-0123", contact: true, texts: true, wording: SHOWN_WORDING };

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

  it("asks for the Terms first", async () => {
    signedIn({ termsVersion: null });
    expect((await post()).status).toBe(403);
    expect(recordJoinConsents).not.toHaveBeenCalled();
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
    expect((await post(body)).status).toBe(status);
    expect(recordJoinConsents).not.toHaveBeenCalled();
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

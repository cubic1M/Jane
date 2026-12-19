import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TERMS_VERSION } from "@/config/legal";

vi.mock("@/lib/rate-limit", () => ({ limitOrNull: vi.fn(async () => null) }));
vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/jane-cash/waitlist", () => ({ joinJaneCashWaitlist: vi.fn() }));

import { joinJaneCashWaitlist } from "@/lib/jane-cash/waitlist";
import { limitOrNull } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";
import { POST } from "./route";

// POST /api/jane-cash/waitlist (spec step 298): the join of the idle-cash card, its plan item and
// the box on /report. Signed in and past the current Terms, as on /api/decisions, with its own
// limit; the writer is mocked here, and the route is run against a real database in
// ./route.integration.test.ts and the writer in src/lib/jane-cash/waitlist.integration.test.ts.

const signedIn = {
  id: "user_1",
  email: "a@example.com",
  role: "user" as const,
  termsVersion: TERMS_VERSION,
};

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/jane-cash/waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

describe("POST /api/jane-cash/waitlist", () => {
  beforeEach(() => {
    vi.mocked(getCurrentUser)
      .mockReset()
      .mockResolvedValue(signedIn as never);
    vi.mocked(limitOrNull).mockReset().mockResolvedValue(null);
    vi.mocked(joinJaneCashWaitlist).mockReset().mockResolvedValue({ added: true });
  });

  it("refuses someone who isn't signed in", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue(null);
    expect((await post({ from: "card" })).status).toBe(401);
    expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
  });

  it("refuses someone who hasn't accepted the current Terms, as /api/decisions does", async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ ...signedIn, termsVersion: null } as never);
    const response = await post({ from: "card" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Accept the Terms first." });
    expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
  });

  it("answers 429 from its own limit, per person, and joins nobody", async () => {
    vi.mocked(limitOrNull).mockResolvedValue(
      NextResponse.json({ error: "Too many requests" }, { status: 429 }),
    );
    expect((await post({ from: "card" })).status).toBe(429);
    expect(limitOrNull).toHaveBeenCalledWith("janeCashWaitlist", "user_1");
    expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid JSON", "{"],
    ["no body", "null"],
    ["a list", [{ from: "card" }]],
    ["no from", {}],
    ["an unknown from", { from: "email" }],
    // The chat offers no join (founders, 2026-12-18), and Home has no box.
    ["the chat", { from: "chat" }],
    ["Home", { from: "home" }],
    ["a from in another case", { from: "Report" }],
    ["a from that isn't a string", { from: ["card"] }],
  ])("refuses %s with 400", async (_case, body) => {
    expect((await post(body)).status).toBe(400);
    expect(joinJaneCashWaitlist).not.toHaveBeenCalled();
  });

  it.each(["card", "plan", "report"] as const)(
    "joins the signed-in person from the %s",
    async (from) => {
      const response = await post({ from });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true, added: true });
      expect(joinJaneCashWaitlist).toHaveBeenCalledWith("user_1", { from });
    },
  );

  it("answers a repeat the same way, saying it added nothing", async () => {
    vi.mocked(joinJaneCashWaitlist).mockResolvedValue({ added: false });
    const response = await post({ from: "plan" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, added: false });
  });

  it("takes only from from the body: the person is the one signed in", async () => {
    await post({ from: "card", userId: "someone_else" });
    expect(joinJaneCashWaitlist).toHaveBeenCalledWith("user_1", { from: "card" });
  });
});

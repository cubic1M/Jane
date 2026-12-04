import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// /join's "Use a different email", and its Google button asking which account.
const cookieSet = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ set: cookieSet })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
}));
vi.mock("next-auth", () => ({ AuthError: class extends Error {} }));
vi.mock("@/auth", () => ({
  auth: vi.fn(async () => ({ user: { id: "u1" } })),
  signIn: vi.fn(),
  signOut: vi.fn(),
  googleEnabled: true,
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/auth-events", () => ({ recordFailedSignIn: vi.fn() }));
vi.mock("@/lib/auth-gate", () => ({ INVITE_COOKIE: "fc_invite" }));
vi.mock("@/lib/invites", () => ({ holdJoinPlace: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ hit: vi.fn(async () => ({ ok: true })), ipKey: () => "ip" }));
vi.mock("@/lib/session", () => ({ HOME_PATH: "/home" }));
vi.mock("@/lib/trial-delete", () => ({ deleteTrialPerson: vi.fn() }));

import { signIn, signOut } from "@/auth";
import { logAudit } from "@/lib/audit";
import { joinWithAnotherEmail, joinWithGoogle, signInWithGoogle } from "@/lib/auth-actions";
import { holdJoinPlace } from "@/lib/invites";

describe("a different email on /join", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AUTH_SECRET", "test-secret");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("signs out, writes it down, and goes back to the email field", async () => {
    await expect(joinWithAnotherEmail()).rejects.toThrow("redirect:/join");
    expect(signOut).toHaveBeenCalledWith({ redirect: false });
    expect(logAudit).toHaveBeenCalledWith({ type: "user", id: "u1" }, "user_signed_out", {
      type: "user",
      id: "u1",
    });
  });

  it("opens no way in: no place held, no ticket set, nobody signed in", async () => {
    await expect(joinWithAnotherEmail()).rejects.toThrow("redirect:/join");
    expect(holdJoinPlace).not.toHaveBeenCalled();
    // The only cookie touched is the remembered address, emptied.
    expect(cookieSet.mock.calls.map(([name, value]) => [name, value])).toEqual([
      ["fc_join_sent", ""],
    ]);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("is not there while the page is off", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
    await expect(joinWithAnotherEmail()).rejects.toThrow("not-found");
    expect(signOut).not.toHaveBeenCalled();
  });

  it("has Google ask which account from /join, and nowhere else", async () => {
    await joinWithGoogle();
    expect(signIn).toHaveBeenLastCalledWith(
      "google",
      { redirectTo: "/join" },
      { prompt: "select_account" },
    );
    await signInWithGoogle();
    expect(signIn).toHaveBeenLastCalledWith("google", { redirectTo: "/home" });
  });
});

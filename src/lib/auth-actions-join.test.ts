import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The sign-up page's form comes back to /join; no other posted value moves anyone anywhere.

const cookieSet = vi.fn();
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ set: cookieSet })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("next-auth", () => ({ AuthError: class extends Error {} }));
vi.mock("@/auth", () => ({
  auth: vi.fn(async () => null),
  googleEnabled: true,
  signIn: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({
  hit: vi.fn(async () => ({ ok: true })),
  ipKey: () => "ip",
}));
vi.mock("@/lib/invites", () => ({
  checkCode: vi.fn(async () => "invalid"),
  joinWaitlist: vi.fn(),
  normalizeCode: (v: string) => v,
  redeemInvite: vi.fn(async () => "ok"),
}));
vi.mock("@/lib/auth-events", () => ({ recordFailedSignIn: vi.fn() }));
vi.mock("@/lib/trial-delete", () => ({ deleteTrialPerson: vi.fn() }));

import { signIn } from "@/auth";
import { signInWithEmail, signInWithGoogle } from "@/lib/auth-actions";
import { hit } from "@/lib/rate-limit";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const redirectTo = () => vi.mocked(signIn).mock.calls[0]![1] as { redirectTo: string };

describe("signing in from /join", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it("comes back to /join, by email and by Google", async () => {
    await signInWithEmail(form({ email: "a@b.co", next: "/join" }));
    expect(redirectTo().redirectTo).toBe("/join");
    vi.mocked(signIn).mockClear();
    await signInWithGoogle(form({ next: "/join" }));
    expect(redirectTo().redirectTo).toBe("/join");
  });

  it.each(["https://evil.example", "//evil.example", "/join/../admin", "/settings", ""])(
    "ignores the posted value %j",
    async (next) => {
      await signInWithEmail(form({ email: "a@b.co", next }));
      expect(redirectTo().redirectTo).toBe("/home");
    },
  );

  it("ignores /join where the page is off", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
    await signInWithEmail(form({ email: "a@b.co", next: "/join" }));
    expect(redirectTo().redirectTo).toBe("/home");
  });

  it("shows what went wrong on /join", async () => {
    await expect(signInWithEmail(form({ email: "no", next: "/join" }))).rejects.toThrow(
      "redirect:/join?error=InvalidEmail",
    );
    await expect(
      signInWithEmail(form({ email: "a@b.co", next: "/join", consent: "", invite: "X" })),
    ).rejects.toThrow("redirect:/join?error=ConsentRequired");
    expect(cookieSet.mock.calls[0]![2]).toMatchObject({ path: "/join" });
    vi.mocked(hit).mockResolvedValueOnce({ ok: false } as never);
    await expect(signInWithEmail(form({ email: "a@b.co", next: "/join" }))).rejects.toThrow(
      "redirect:/join?error=TooManyRequests",
    );
    await expect(
      signInWithGoogle(form({ next: "/join", consent: "on", invite: "X" })),
    ).rejects.toThrow("redirect:/join?error=InvalidInvite");
  });

  it("leaves /signup and /login as they were", async () => {
    await expect(signInWithEmail(form({ email: "no" }))).rejects.toThrow(
      "redirect:/login?error=InvalidEmail",
    );
    await expect(signInWithGoogle(form({ consent: "on", invite: "X" }))).rejects.toThrow(
      "redirect:/signup?error=InvalidInvite",
    );
  });
});

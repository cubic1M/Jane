import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A mistyped email on /join: "check your email" shows it and leads back to /join.
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) =>
      options?.maxAge === 0 ? jar.delete(name) : jar.set(name, value),
  })),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children: string }) => <a href={props.href}>{props.children}</a>,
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
  auth: vi.fn(async () => null),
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

import CheckEmailPage from "@/app/(auth)/login/check-email/page";
import { TERMS_VERSION } from "@/config/legal";
import { joinWithAnotherEmail, joinWithEmail, signInWithEmail } from "@/lib/auth-actions";
import { joinSentTo } from "./sent";

const TYPO = "sam@gmial.test";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const page = async () => renderToStaticMarkup(await CheckEmailPage());
const switchOff = () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
};

describe("check your email, for someone who came from /join", () => {
  beforeEach(() => jar.clear());
  afterEach(() => vi.unstubAllEnvs());

  it("shows the address they typed and leads back to /join", async () => {
    await joinWithEmail(form({ email: ` ${TYPO} ` }));
    expect(await joinSentTo()).toBe(TYPO);
    const html = await page();
    expect(html).toContain(TYPO);
    expect(html).toContain('href="/join?again=1"');
    expect(html).not.toMatch(/href="\/(login|signup)/);
    // Out of the activity log's reach.
    expect(html.replace(/<span data-private[^>]*>.*?<\/span>/g, "")).not.toContain(TYPO);
  });

  it("is as it was for /login, after a /join try too", async () => {
    await joinWithEmail(form({ email: TYPO }));
    await signInWithEmail(form({ email: "me@example.test", terms: TERMS_VERSION }));
    const html = await page();
    expect(html).not.toContain(TYPO);
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/signup"');
  });

  it("forgets the address when that person leaves their account", async () => {
    await joinWithEmail(form({ email: TYPO }));
    await expect(joinWithAnotherEmail()).rejects.toThrow("redirect:/join");
    expect(await joinSentTo()).toBeNull();
  });

  it("reads nothing while /join is off, or from a cookie that isn't an address", async () => {
    jar.set("fc_join_sent", "not an address");
    expect(await joinSentTo()).toBeNull();
    jar.set("fc_join_sent", TYPO);
    switchOff();
    expect(await joinSentTo()).toBeNull();
    expect(await page()).toContain('href="/login"');
  });
});

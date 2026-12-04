import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// The one way to an account without an invite is a sign-up started on /join while that page is on
// (src/lib/invites.ts holdJoinPlace). Here Auth.js's signIn is stood in for by what it does: ask
// allowSignIn when a link is requested, and again when it's opened. Runs against a real, migrated
// Postgres.

const url = process.env.TEST_DATABASE_URL;

const { jar, asked } = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { jar: new Map<string, string>(), asked: [] as unknown[] };
});

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) =>
      options?.maxAge === 0 ? jar.delete(name) : jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  })),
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
  googleEnabled: true,
  auth: vi.fn(async () => null),
  signOut: vi.fn(),
  // A link asked for: Auth.js asks the gate first. (Google asks only on the way back.)
  signIn: vi.fn(async (provider: string, options: { email?: string; redirectTo: string }) => {
    const { allowSignIn } = await import("@/lib/auth-gate");
    asked.push(
      provider === "resend"
        ? await allowSignIn({
            user: { email: options.email },
            account: { provider },
            email: { verificationRequest: true },
          })
        : provider,
    );
  }),
}));
vi.mock("@/lib/session", () => ({ HOME_PATH: "/home" }));
vi.mock("@/lib/trial-delete", () => ({ deleteTrialPerson: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  hit: vi.fn(async () => ({ ok: true })),
  ipKey: () => "ip",
  clientIp: () => null,
}));
vi.mock("@/lib/user-sessions", () => ({ emailOfSession: vi.fn(async () => null) }));

import { signIn } from "@/auth";
import {
  joinWithEmail,
  joinWithGoogle,
  signInWithEmail,
  signInWithGoogle,
} from "@/lib/auth-actions";
import { INVITE_COOKIE, allowSignIn } from "@/lib/auth-gate";
import {
  JOIN_PLACE_CODE,
  createInviteCode,
  holdJoinPlace,
  mayCreateAccount,
  redeemInvite,
} from "@/lib/invites";
import { hit } from "@/lib/rate-limit";
import { JOIN_COOKIE, joinTicket } from "./ticket";

const REFUSED = "/signup?error=InviteRequired";
const NOTHING_SENT = "/api/auth/verify-request?provider=resend&type=email";

const switchOff = () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_URL", "https://jane-dusky.vercel.app");
};

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

// The link opened: Auth.js asks the gate again before it makes the account.
const open = (email: string) => allowSignIn({ user: { email }, account: { provider: "resend" } });
const google = (email: string) =>
  allowSignIn({
    user: { email },
    account: { provider: "google" },
    profile: { email, email_verified: true },
  });

// The way in is one row for every test file, and one of them turns it off for a moment: the files
// that use it take turns (a lock held by its own connection, let go when that closes).
function takeTurnsWithTheWayIn() {
  let turn: Client;
  beforeAll(async () => {
    turn = new Client({ connectionString: url });
    await turn.connect();
    await turn.query("SELECT pg_advisory_lock(hashtext('join-way-tests'))");
  }, 120_000);
  afterAll(async () => {
    await turn?.end();
  });
}

describe.runIf(url)("signing up without an invite", () => {
  takeTurnsWithTheWayIn();
  let client: PrismaClient;
  const emails: string[] = [];
  const codes: string[] = [];
  const address = () => {
    const email = `no-invite-${crypto.randomUUID()}@example.com`;
    emails.push(email);
    return email;
  };
  const place = (email: string) =>
    client.betaAccess.findUnique({ where: { email }, include: { inviteCode: true } });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    jar.clear();
    asked.length = 0;
    vi.stubEnv("BETA_INVITE_ONLY", "true");
    vi.stubEnv("AUTH_SECRET", "test-secret");
    vi.mocked(signIn).mockClear();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await client.inviteCode.updateMany({
      where: { code: JOIN_PLACE_CODE },
      data: { revokedAt: null },
    });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { email: { in: emails } } });
    await client.betaAccess.deleteMany({ where: { email: { in: emails } } });
    await client.inviteCode.deleteMany({ where: { id: { in: codes } } });
    await client.$disconnect();
  });

  describe("with the page off", () => {
    beforeEach(switchOff);

    it("has no actions of its own, and holds no place", async () => {
      const email = address();
      await expect(joinWithEmail(form({ email }))).rejects.toThrow("not-found");
      await expect(joinWithGoogle()).rejects.toThrow("not-found");
      await holdJoinPlace(email);
      expect(signIn).not.toHaveBeenCalled();
      expect(jar.size).toBe(0);
      expect(await place(email)).toBeNull();
    });

    it("refuses a new address through /login, /signup and Auth.js's own route", async () => {
      const email = address();
      const extras = { next: "/join", join: "1", from: "/join" };
      await signInWithEmail(form({ email, ...extras }));
      expect(asked).toEqual([NOTHING_SENT]);
      await signInWithEmail(form({ email, consent: "on", ...extras }));
      expect(asked).toEqual([NOTHING_SENT, NOTHING_SENT]);
      expect(await open(email)).toBe(REFUSED);
      expect(await place(email)).toBeNull();
    });

    it("refuses Google even with a ticket the page signed", async () => {
      const email = address();
      jar.set(JOIN_COOKIE, joinTicket()!);
      expect(await google(email)).toBe(REFUSED);
      expect(await place(email)).toBeNull();
    });

    it("refuses a place left from when the page was on", async () => {
      vi.unstubAllEnvs();
      vi.stubEnv("BETA_INVITE_ONLY", "true");
      const email = address();
      await holdJoinPlace(email);
      expect(await mayCreateAccount(email)).toBe(true);
      switchOff();
      expect(await mayCreateAccount(email)).toBe(false);
      expect(await open(email)).toBe(REFUSED);
    });

    it("knows no code by the page's own name, typed or in a cookie", async () => {
      const email = address();
      expect(await redeemInvite(JOIN_PLACE_CODE, email)).toBe("invalid");
      jar.set(INVITE_COOKIE, JOIN_PLACE_CODE);
      expect(await open(email)).toBe(REFUSED);
      expect(await place(email)).toBeNull();
    });
  });

  describe("with the page on", () => {
    it("lets in an address that started on /join, to the link and through it", async () => {
      const email = address();
      await joinWithEmail(form({ email: email.toUpperCase() }));
      expect(asked).toEqual([true]);
      expect(vi.mocked(signIn).mock.calls[0]![1]).toMatchObject({ redirectTo: "/join" });
      expect(await open(email)).toBe(true);
      expect((await place(email))?.inviteCode.code).toBe(JOIN_PLACE_CODE);
    });

    it("lets in nobody else: /login, /signup and Auth.js's own route still ask for an invite", async () => {
      await joinWithEmail(form({ email: address() }));
      asked.length = 0;
      const email = address();
      await signInWithEmail(form({ email, next: "/join", join: "1" }));
      await signInWithEmail(form({ email, consent: "on" }));
      expect(asked).toEqual([NOTHING_SENT, NOTHING_SENT]);
      expect(await open(email)).toBe(REFUSED);
      expect(await google(email)).toBe(REFUSED);
      expect(await place(email)).toBeNull();
    });

    it("keeps the limit on sign-in links, before any place is held", async () => {
      const email = address();
      vi.mocked(hit).mockResolvedValueOnce({ ok: false } as never);
      await expect(joinWithEmail(form({ email }))).rejects.toThrow(
        "redirect:/join?error=TooManyRequests",
      );
      expect(hit).toHaveBeenCalledWith("auth", "ip");
      expect(signIn).not.toHaveBeenCalled();
      expect(await place(email)).toBeNull();
    });

    it("refuses what isn't an address", async () => {
      await expect(joinWithEmail(form({ email: "nobody" }))).rejects.toThrow(
        "redirect:/join?error=InvalidEmail",
      );
      expect(signIn).not.toHaveBeenCalled();
    });

    it("holds no place for someone with an account already, who still gets their link", async () => {
      const email = address();
      await client.user.create({ data: { email } });
      await joinWithEmail(form({ email }));
      expect(asked).toEqual([true]);
      expect(await place(email)).toBeNull();
    });

    it("lets Google in only from the page's own button, once", async () => {
      await joinWithGoogle();
      expect(jar.has(JOIN_COOKIE)).toBe(true);
      const email = address();
      expect(await google(email)).toBe(true);
      expect(jar.has(JOIN_COOKIE)).toBe(false);
      expect(await google(address())).toBe(REFUSED);
    });

    it.each([
      ["made up", `9999999999999.${"0".repeat(64)}`],
      ["expired", joinTicket(Date.now() - 60 * 60_000, "test-secret")!],
      ["signed with another secret", joinTicket(Date.now(), "other")!],
    ])("refuses a ticket that is %s", async (_, ticket) => {
      jar.set(JOIN_COOKIE, ticket);
      const email = address();
      expect(await google(email)).toBe(REFUSED);
      expect(await place(email)).toBeNull();
    });

    it("doesn't let a ticket open the email route, or follow someone to /login", async () => {
      jar.set(JOIN_COOKIE, joinTicket()!);
      const email = address();
      expect(await open(email)).toBe(REFUSED);
      expect(await place(email)).toBeNull();
      await signInWithGoogle();
      expect(jar.has(JOIN_COOKIE)).toBe(false);
    });

    it("closes when a founder turns the page's way in off", async () => {
      const before = address();
      await joinWithEmail(form({ email: before }));
      await client.inviteCode.update({
        where: { code: JOIN_PLACE_CODE },
        data: { revokedAt: new Date() },
      });
      expect(await open(before)).toBe(REFUSED);
      const after = address();
      await joinWithEmail(form({ email: after }));
      expect(await place(after)).toBeNull();
    });

    it("gives way to a real invite, which still counts with the page off", async () => {
      const email = address();
      await holdJoinPlace(email);
      const invite = await createInviteCode({ maxUses: 1, note: null, expiresAt: null });
      codes.push(invite.id);
      expect(await redeemInvite(invite.code, email)).toBe("ok");
      expect((await place(email))?.inviteCode.id).toBe(invite.id);
      switchOff();
      expect(await mayCreateAccount(email)).toBe(true);
    });

    it("holds one place however often it is asked", async () => {
      const email = address();
      // Counted at this client: the way in's total is every test file's, running alongside.
      let counted = 0;
      const watching = client.$extends({
        query: {
          inviteCode: {
            update({ args, query }) {
              counted++;
              return query(args);
            },
          },
        },
      }) as unknown as PrismaClient;
      await holdJoinPlace(email, { client: watching });
      await holdJoinPlace(email, { client: watching });
      expect(counted).toBe(1);
      const audits = await client.auditLog.findMany({ where: { event: "invite_redeemed" } });
      expect(JSON.stringify(audits)).not.toContain(email);
    });
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

// A place held by /join meeting a real invite, and writers arriving together (CodeRabbit on the
// page's PR). Runs against a real, migrated Postgres.

const url = process.env.TEST_DATABASE_URL;

const { jar, auditDown } = vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  return { jar: new Map<string, string>(), auditDown: { now: false } };
});

// The real audit log, with a switch that makes it fail.
vi.mock("@/lib/audit", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/audit")>();
  return {
    ...real,
    logAudit: (...args: Parameters<typeof real.logAudit>) =>
      auditDown.now ? Promise.reject(new Error("the audit log is down")) : real.logAudit(...args),
  };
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
  signIn: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ HOME_PATH: "/home" }));
vi.mock("@/lib/trial-delete", () => ({ deleteTrialPerson: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  hit: vi.fn(async () => ({ ok: true })),
  ipKey: () => "ip",
  clientIp: () => null,
}));
vi.mock("@/lib/user-sessions", () => ({ emailOfSession: vi.fn(async () => null) }));

import { joinWithGoogle, signInWithGoogle } from "@/lib/auth-actions";
import { AS_SYSTEM_SQL } from "@/lib/rls";
import { INVITE_COOKIE, allowSignIn } from "@/lib/auth-gate";
import { JOIN_PLACE_CODE, createInviteCode, holdJoinPlace, redeemInvite } from "@/lib/invites";

const TRIALS = 8;

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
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

describe.runIf(url)("a place /join holds", () => {
  takeTurnsWithTheWayIn();
  let client: PrismaClient;
  const emails: string[] = [];
  const codes: string[] = [];
  const address = () => {
    const email = `join-place-${crypto.randomUUID()}@example.com`;
    emails.push(email);
    return email;
  };
  const invite = async (maxUses = 1) => {
    const made = await createInviteCode({ maxUses, note: null, expiresAt: null });
    codes.push(made.id);
    return made;
  };
  const place = (email: string) =>
    client.betaAccess.findUnique({ where: { email }, include: { inviteCode: true } });
  const uses = async (id: string) =>
    (await client.inviteCode.findUniqueOrThrow({ where: { id } })).uses;

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    jar.clear();
    vi.stubEnv("BETA_INVITE_ONLY", "true");
    vi.stubEnv("AUTH_SECRET", "test-secret");
  });
  afterEach(() => {
    auditDown.now = false;
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await client.betaAccess.deleteMany({ where: { email: { in: emails } } });
    await client.inviteCode.deleteMany({ where: { id: { in: codes } } });
    await client.$disconnect();
  });

  describe("and an invite typed at /signup", () => {
    it("is replaced by the invite when Google finishes that sign-up", async () => {
      const email = address();
      await holdJoinPlace(email);
      const typed = await invite();
      await signInWithGoogle(form({ invite: typed.code, consent: "on" }));
      expect(await google(email)).toBe(true);
      expect((await place(email))?.inviteCode.id).toBe(typed.id);
      expect(await uses(typed.id)).toBe(1);
    });

    it("isn't spent by /join's own Google button, whatever /signup left behind", async () => {
      const email = address();
      const left = await invite();
      jar.set(INVITE_COOKIE, left.code);
      await joinWithGoogle();
      expect(await google(email)).toBe(true);
      expect((await place(email))?.inviteCode.code).toBe(JOIN_PLACE_CODE);
      expect(await uses(left.id)).toBe(0);
    });

    it("isn't spent on an address that already has its account", async () => {
      const email = address();
      await holdJoinPlace(email);
      await client.user.create({ data: { email } });
      const typed = await invite();
      try {
        expect(await redeemInvite(typed.code, email)).toBe("ok");
        expect(await uses(typed.id)).toBe(0);
        expect((await place(email))?.inviteCode.code).toBe(JOIN_PLACE_CODE);
      } finally {
        await client.user.deleteMany({ where: { email } });
      }
    });

    it("isn't spent on an address nobody has proven (Auth.js's own email route)", async () => {
      const email = address();
      await holdJoinPlace(email);
      const typed = await invite();
      jar.set(INVITE_COOKIE, typed.code);
      const asked = await allowSignIn({
        user: { email },
        account: { provider: "resend" },
        email: { verificationRequest: true },
      });
      expect(asked).toBe(true);
      expect(await uses(typed.id)).toBe(0);
    });
  });

  describe("with writers at once", () => {
    it("spends one use when two codes are redeemed for it together", async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const email = address();
        await holdJoinPlace(email);
        const [a, b] = [await invite(), await invite()];
        const results = await Promise.all([
          redeemInvite(a.code, email),
          redeemInvite(b.code, email),
        ]);
        expect(results).toEqual(["ok", "ok"]);
        const spent = [await uses(a.id), await uses(b.id)];
        expect(spent[0]! + spent[1]!).toBe(1);
        expect((await place(email))?.inviteCode.id).toBe(spent[0] ? a.id : b.id);
      }
    });

    it("spends one use when one code is sent twice together", async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const email = address();
        await holdJoinPlace(email);
        const twice = await invite(5);
        await Promise.all([redeemInvite(twice.code, email), redeemInvite(twice.code, email)]);
        expect(await uses(twice.id)).toBe(1);
      }
    });

    it("lets a redemption finish when /join holds the address part way through it", async () => {
      const email = address();
      const typed = await invite();
      let held = false;
      // /join's hold lands between redeemInvite's first read and its write.
      const midway = client.$extends({
        query: {
          inviteCode: {
            async findUnique({ args, query }) {
              if (!held) {
                held = true;
                await holdJoinPlace(email, { client });
              }
              return query(args);
            },
          },
        },
      }) as unknown as PrismaClient;
      expect(await redeemInvite(typed.code, email, { client: midway })).toBe("ok");
      expect((await place(email))?.inviteCode.id).toBe(typed.id);
      expect(await uses(typed.id)).toBe(1);
    });

    // The second send reads the place before the first has written it, and the code after.
    it("lets an address's own last use through when it is sent twice", async () => {
      const email = address();
      await holdJoinPlace(email);
      const last = await invite(1);
      let first = false;
      const between = client.$extends({
        query: {
          inviteCode: {
            async findUnique({ args, query }) {
              if (!first) {
                first = true;
                expect(await redeemInvite(last.code, email, { client })).toBe("ok");
              }
              return query(args);
            },
          },
        },
      }) as unknown as PrismaClient;
      expect(await redeemInvite(last.code, email, { client: between })).toBe("ok");
      expect(await uses(last.id)).toBe(1);
      // Anyone else finds it used up, as before.
      expect(await redeemInvite(last.code, address())).toBe("used_up");
    });

    it("gives the way in its use back when a real invite takes the place over", async () => {
      const email = address();
      await holdJoinPlace(email);
      const typed = await invite();
      // Seen at this client: the way in's total is every test file's, running alongside.
      const returned: unknown[] = [];
      const watching = client.$extends({
        query: {
          inviteCode: {
            updateMany({ args, query }) {
              returned.push(args);
              return query(args);
            },
          },
        },
      }) as unknown as PrismaClient;
      expect(await redeemInvite(typed.code, email, { client: watching })).toBe("ok");
      expect(returned).toEqual([
        { where: { code: JOIN_PLACE_CODE, uses: { gt: 0 } }, data: { uses: { decrement: 1 } } },
      ]);
      // Not for an address that held nothing.
      returned.length = 0;
      const other = await invite();
      await redeemInvite(other.code, address(), { client: watching });
      expect(returned).toEqual([]);
    });

    // The nightly release deletes a place, then gives its use back (src/lib/retention.ts). A
    // redemption arriving in between must wait for the place before it touches either count.
    it("doesn't deadlock with the release of the very place it is taking over", async () => {
      const email = address();
      await holdJoinPlace(email);
      const typed = await invite();
      const release = new Client({ connectionString: url });
      await release.connect();
      try {
        await release.query("BEGIN");
        await release.query(AS_SYSTEM_SQL);
        await release.query("DELETE FROM beta_access WHERE email = $1", [email]);
        const redeeming = redeemInvite(typed.code, email);
        redeeming.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 750));
        await release.query(
          "UPDATE invite_codes SET uses = GREATEST(uses - 1, 0) WHERE code = $1",
          [JOIN_PLACE_CODE],
        );
        await release.query("COMMIT");
        expect(await redeeming).toBe("ok");
      } finally {
        await release.query("ROLLBACK").catch(() => undefined);
        await release.end();
      }
      expect((await place(email))?.inviteCode.id).toBe(typed.id);
      expect(await uses(typed.id)).toBe(1);
    });

    it("ends with the real invite when both arrive together", async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const email = address();
        const typed = await invite();
        await Promise.all([redeemInvite(typed.code, email), holdJoinPlace(email)]);
        expect((await place(email))?.inviteCode.id).toBe(typed.id);
        expect(await uses(typed.id)).toBe(1);
      }
    });

    it("holds one place when asked twice together", async () => {
      for (let trial = 0; trial < TRIALS; trial++) {
        const email = address();
        await Promise.all([holdJoinPlace(email), holdJoinPlace(email)]);
        expect((await place(email))?.inviteCode.code).toBe(JOIN_PLACE_CODE);
      }
    });
  });

  describe("is written whole or not at all", () => {
    const down = async (): Promise<never> => {
      throw new Error("it is down");
    };
    const BROKEN = {
      "the use count": () => client.$extends({ query: { inviteCode: { update: down } } }),
      "the audit entry": () => client.$extends({ query: { auditLog: { create: down } } }),
    };

    it("spends nothing and moves nothing when a redemption can't be written down", async () => {
      const email = address();
      await holdJoinPlace(email);
      const typed = await invite();
      auditDown.now = true;
      await expect(redeemInvite(typed.code, email)).rejects.toThrow("is down");
      expect(await uses(typed.id)).toBe(0);
      expect((await place(email))?.inviteCode.code).toBe(JOIN_PLACE_CODE);
      auditDown.now = false;
      expect(await redeemInvite(typed.code, email)).toBe("ok");
      expect(
        await client.auditLog.count({ where: { event: "invite_redeemed", targetId: typed.id } }),
      ).toBe(1);
    });

    it.each(["the use count", "the audit entry"] as const)(
      "leaves no place when %s can't be written",
      async (what) => {
        const email = address();
        await holdJoinPlace(address()); // The way in's own row exists.
        const broken = BROKEN[what]() as unknown as PrismaClient;
        await expect(holdJoinPlace(email, { client: broken })).rejects.toThrow("it is down");
        expect(await place(email)).toBeNull();
        await holdJoinPlace(email, { client });
        expect(await place(email)).not.toBeNull();
      },
    );
  });
});

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Where the Jane Cash waitlist's event goes (spec step 298), with no database: the step keeps it out
// of PostHog until the founders add it to POSTHOG_EVENTS, hides it from Who saw my data (the person's
// own tap), and nobody on the list is emailed about it.

const { create, createMany, captureImmediate, PostHogMock } = vi.hoisted(() => {
  const captureImmediate = vi.fn();
  return {
    create: vi.fn(),
    createMany: vi.fn(),
    captureImmediate,
    PostHogMock: vi.fn(function () {
      return { captureImmediate };
    }),
  };
});

vi.mock("@/lib/db", () => ({ db: { analyticsEvent: { create } } }));
vi.mock("posthog-node", () => ({ PostHog: PostHogMock }));
vi.mock("@/lib/db-scoped", () => ({
  scopedFor: vi.fn(() => ({ janeCashWaitlist: { createMany } })),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));

import { ACCESS_EVENTS } from "@/config/access-log";
import { ACTIVITY_EVENTS } from "@/config/retention";
import { resetAnalyticsForTests, track } from "@/lib/analytics";
import { POSTHOG_EVENTS } from "@/lib/analytics-events";
import { logAudit } from "@/lib/audit";
import { TEAM_ACCESS_RULES } from "@/lib/team-access";
import { joinJaneCashWaitlist } from "./waitlist";

const EVENT = "jane_cash_waitlist_joined";

describe("the jane_cash_waitlist_joined event", () => {
  it("stays out of PostHog until the founders add it", () => {
    expect(POSTHOG_EVENTS.has(EVENT)).toBe(false);
  });

  it("is the person's own doing, hidden from Who saw my data", () => {
    expect(TEAM_ACCESS_RULES[EVENT]).toEqual({ shown: false, because: "own" });
  });

  // An access-log event outlives Delete all my data; this one goes with the person's audit rows.
  it("isn't an access-log event, and counts as the person using the app, as Reserve does", () => {
    expect((ACCESS_EVENTS as readonly string[]).includes(EVENT)).toBe(false);
    expect(ACTIVITY_EVENTS).toContain(EVENT);
    expect(ACTIVITY_EVENTS).toContain("membership_reserved");
  });
});

describe("the waitlist's writer", () => {
  // The code, without its comments, which say why it doesn't use recordDecision.
  const codeOf = (file: string) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
  const importsOf = (code: string) =>
    [...code.matchAll(/^import[^;]*?from "([^"]+)";/gm)].map(([, from]) => from);
  const source = codeOf("src/lib/jane-cash/waitlist.ts");
  const imports = importsOf(source);

  it("emails nobody: it imports nothing that sends an email, a notification or a push", () => {
    expect(imports.length).toBeGreaterThan(0);
    expect(
      imports.filter((from) => /email|resend|notify|push|digest|daily-report/i.test(from)),
    ).toEqual([]);
  });

  // Mail goes out through modules whose names don't say so (alerts, team-send, agent/mail), and
  // the route could send it as well as the writer. So this is everything either one may load:
  // the person's session and Terms, the limit, the words, the table, the audit log and our own
  // analytics. A new import is added here by hand, once it sends nothing.
  it("and neither it nor its route loads anything but these, none of which sends anything", () => {
    const route = codeOf("src/app/api/jane-cash/waitlist/route.ts");
    expect([...imports].sort()).toEqual([
      "@/config/jane-cash",
      "@/generated/prisma/client",
      "@/lib/analytics",
      "@/lib/audit",
      "@/lib/db",
      "@/lib/db-scoped",
    ]);
    expect(importsOf(route).sort()).toEqual([
      "@/config/jane-cash",
      "@/lib/before-terms",
      "@/lib/jane-cash/waitlist",
      "@/lib/rate-limit",
      "@/lib/session",
      "next/server",
    ]);
    // No other way in: a bare import, one made as the code runs, or a require.
    for (const code of [source, route]) {
      expect(code).not.toMatch(/^import\s+"|\bimport\s*\(|\brequire\s*\(/m);
      expect(code).not.toMatch(/\bfetch\s*\(/);
    }
  });

  // recordDecision saves the card with its amounts and answers it; a join does neither.
  it("never goes through recordDecision or the decisions module", () => {
    expect(imports.filter((from) => /decision/i.test(from))).toEqual([]);
    expect(source).not.toMatch(/recordDecision/);
  });
});

describe("a real person's join", () => {
  beforeEach(() => {
    vi.stubEnv("POSTHOG_KEY", "phc_test");
    resetAnalyticsForTests();
    create.mockReset().mockResolvedValue({});
    createMany.mockReset().mockResolvedValue({ count: 1 });
    captureImmediate.mockReset().mockResolvedValue(undefined);
    vi.mocked(logAudit).mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetAnalyticsForTests();
  });

  it("writes who and when, and is kept in our own table, with PostHog sent nothing", async () => {
    expect(await joinJaneCashWaitlist("cm_real_person", { from: "card" })).toEqual({
      added: true,
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [{ userId: "cm_real_person", joinedAt: expect.any(Date) }],
      skipDuplicates: true,
    });
    expect(logAudit).toHaveBeenCalledWith({ type: "user", id: "cm_real_person" }, EVENT, null, {
      from: "card",
    });
    expect(create).toHaveBeenCalledWith({
      data: { userId: "cm_real_person", name: EVENT, properties: { from: "card" } },
    });
    expect(captureImmediate).not.toHaveBeenCalled();

    // PostHog is switched on here: an event on its list does reach it, so the silence above is
    // the join's own.
    await track("cm_real_person", "decision_yes", {});
    expect(captureImmediate).toHaveBeenCalledTimes(1);
  });

  it("writes no audit row and no event when the person was already on the list", async () => {
    createMany.mockResolvedValue({ count: 0 });
    expect(await joinJaneCashWaitlist("cm_real_person", { from: "plan" })).toEqual({
      added: false,
    });
    expect(logAudit).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(captureImmediate).not.toHaveBeenCalled();
  });
});

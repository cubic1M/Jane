import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const spies = vi.hoisted(() => ({ track: vi.fn(), logAudit: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: spies.track }));
vi.mock("@/lib/audit", () => ({
  logAudit: spies.logAudit,
  SYSTEM_ACTOR: { type: "system", id: null },
}));

import { TAX_FINDING_RENOTIFY } from "@/config/tax-facts";
import { forgetToldRecord } from "@/lib/tax-facts/through";
import type { TaxHousehold } from "@/planning/tax-engine/facts";
import { householdOf, type FactSeed } from "@/planning/tax-engine/household-of";
import type { TaxRule } from "@/planning/tax-engine/rule";
import { TOY_CHILD_RULE, TOY_STUDENT_RULE } from "@/planning/tax-engine/toy-rules";
import { recordTaxFindings, worthSayingAgain } from "./tax-findings";

// The store for what the rule engine finds (tax roadmap T12): the same facts give no new row and no
// new line in the audit log or analytics; a fact the rule reads changes the fingerprint and an
// unrelated one does not; a "no" is kept; a card is said again only for a real change; Forget
// deletes every row. Runs against a real, migrated Postgres.

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-11-29T12:00:00Z");
const TODAY = "2026-11-29";
const YEAR = 2026;
const STUDENT: TaxRule = { ...TOY_STUDENT_RULE, topic: "education_credit" };
const CHILD: TaxRule = { ...TOY_CHILD_RULE, topic: "earned_income_credit" };
const RULES = [STUDENT, CHILD];
const CARD = { student: "taxes:education_credit:2026", child: "taxes:earned_income_credit:2026" };

const FACTS: FactSeed[] = [
  { key: "residency.status", value: "citizen_or_green_card" },
  { key: "person.half_time", value: true },
  { key: "filing.status", value: "single" },
];
const household = (facts: FactSeed[], children = 0, year = YEAR) =>
  householdOf({
    taxYear: year,
    today: TODAY,
    facts: [
      ...facts,
      ...Array.from({ length: children }, (_, i) => ({
        key: "member.months_lived_with_you" as const,
        member: `child:c${i}`,
        value: 12,
      })),
    ],
    members: Array.from({ length: children }, (_, i) => ({
      key: `child:c${i}`,
      label: `Child ${i}`,
      relationship: "child",
    })),
  });

describe("worthSayingAgain", () => {
  it("is yes for a card never shown, for a new outcome, and for a rise of 20% and $100 together", () => {
    expect(
      worthSayingAgain({ outcome: null, highCents: null }, { outcome: "yes", highCents: 5 }),
    ).toBe(true);
    expect(
      worthSayingAgain(
        { outcome: "unknown", highCents: 100_000 },
        { outcome: "yes", highCents: 100_000 },
      ),
    ).toBe(true);
    expect(
      worthSayingAgain(
        { outcome: "yes", highCents: 100_000 },
        { outcome: "yes", highCents: 120_000 },
      ),
    ).toBe(true);
  });
  it("is no for a small rise, a rise under $100, a fall and no change", () => {
    const shown = { outcome: "yes", highCents: 100_000 };
    expect(worthSayingAgain(shown, { outcome: "yes", highCents: 100_000 })).toBe(false);
    expect(worthSayingAgain(shown, { outcome: "yes", highCents: 119_999 })).toBe(false);
    expect(worthSayingAgain(shown, { outcome: "yes", highCents: 50_000 })).toBe(false);
    const small = { outcome: "yes", highCents: 10_000 };
    expect(
      worthSayingAgain(small, {
        outcome: "yes",
        highCents: 10_000 + TAX_FINDING_RENOTIFY.riseCents - 1,
      }),
    ).toBe(false);
  });
});

describe.runIf(url)("recordTaxFindings", () => {
  let client: PrismaClient;
  const created: string[] = [];
  async function person() {
    const user = await client.user.create({
      data: { email: `tax-findings-${crypto.randomUUID()}@example.com` },
    });
    created.push(user.id);
    return user.id;
  }
  const record = (
    userId: string,
    households: Parameters<typeof recordTaxFindings>[1],
    shown: string[] = [],
    now = NOW,
    reload?: (taxYear: number) => Promise<TaxHousehold>,
  ) =>
    recordTaxFindings(userId, households, new Set(shown), {
      client,
      now,
      rules: RULES,
      // The record unchanged since the scan read it, unless a test says it moved.
      reload: reload ?? (async (year) => households![year]),
    });
  const rows = (userId: string) =>
    client.taxFinding.findMany({ where: { userId }, orderBy: { ruleId: "asc" } });
  const row = async (userId: string, ruleId: string, year = YEAR) =>
    await client.taxFinding.findFirstOrThrow({ where: { userId, ruleId, taxYear: year } });

  beforeAll(() => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  beforeEach(() => {
    spies.track.mockClear();
    spies.logAudit.mockClear();
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
  });

  it("stores one row per rule and year, with the verdict, the range, the trace and the fingerprint", async () => {
    const id = await person();
    await record(id, { [YEAR]: household(FACTS, 2) });
    const stored = await rows(id);
    expect(stored.map((r) => r.ruleId)).toEqual(["toy.child", "toy.student"]);
    const student = stored.find((r) => r.ruleId === "toy.student")!;
    expect(student).toMatchObject({
      taxYear: YEAR,
      outcome: "yes",
      claimant: "self",
      ruleVersion: STUDENT.version,
      missing: [],
    });
    expect(student.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(student.amountHighCents).toBeGreaterThan(0);
    const trace = student.trace as {
      figure: { id: string };
      read: { key: string; origin: string }[];
    };
    expect(trace.figure.id).toBe("credit.toy_student");
    expect(trace.read.map((r) => r.key)).toContain("person.half_time");
    expect(trace.read.every((r) => r.origin === "answer")).toBe(true);
  });

  it("the same facts a second and third time give no new row, no audit line and no renotify", async () => {
    const id = await person();
    const h = household(FACTS, 1);
    await record(id, { [YEAR]: h }, [CARD.student, CARD.child]);
    const first = await rows(id);
    const auditAfterFirst = spies.logAudit.mock.calls.length;
    const trackAfterFirst = spies.track.mock.calls.length;
    expect(trackAfterFirst).toBe(2);
    await record(
      id,
      { [YEAR]: h },
      [CARD.student, CARD.child],
      new Date(NOW.getTime() + 3_600_000),
    );
    await record(
      id,
      { [YEAR]: h },
      [CARD.student, CARD.child],
      new Date(NOW.getTime() + 7_200_000),
    );
    const after = await rows(id);
    expect(after).toHaveLength(first.length);
    expect(after.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(after.map((r) => r.firstSeenAt.getTime())).toEqual(
      first.map((r) => r.firstSeenAt.getTime()),
    );
    expect(after.map((r) => r.fingerprint)).toEqual(first.map((r) => r.fingerprint));
    expect(after.map((r) => r.shownAt?.getTime())).toEqual(first.map((r) => r.shownAt?.getTime()));
    expect(spies.logAudit.mock.calls.length).toBe(auditAfterFirst);
    expect(spies.track.mock.calls.length).toBe(trackAfterFirst);
    // Evaluated again, though.
    expect(after[0].lastEvaluatedAt.getTime()).toBeGreaterThan(first[0].lastEvaluatedAt.getTime());
  });

  it("a fact the rule reads changes its fingerprint; one it does not read leaves it alone", async () => {
    const id = await person();
    await record(id, { [YEAR]: household(FACTS) });
    const before = await row(id, "toy.student");
    // Not read by the toy student rule: a home state.
    await record(id, { [YEAR]: household([...FACTS, { key: "home.state", value: "CA" }]) });
    expect((await row(id, "toy.student")).fingerprint).toBe(before.fingerprint);
    // Read by it: filing status.
    await record(id, {
      [YEAR]: household([
        ...FACTS.filter((f) => f.key !== "filing.status"),
        { key: "filing.status", value: "head_of_household" },
      ]),
    });
    expect((await row(id, "toy.student")).fingerprint).not.toBe(before.fingerprint);
  });

  it("a no is stored, kept across rescans, and audited once when it comes about", async () => {
    const id = await person();
    await record(id, { [YEAR]: household(FACTS) });
    spies.logAudit.mockClear();
    const noFacts = FACTS.map((f) => (f.key === "person.half_time" ? { ...f, value: false } : f));
    await record(id, { [YEAR]: household(noFacts) });
    await record(id, { [YEAR]: household(noFacts) });
    const stored = await row(id, "toy.student");
    expect(stored.outcome).toBe("no");
    expect(stored.amountHighCents).toBe(0);
    expect((stored.trace as { failed: { conditionId: string } }).failed.conditionId).toBe(
      "half_time",
    );
    const changes = spies.logAudit.mock.calls.filter((c) => c[1] === "tax_finding_changed");
    expect(changes).toHaveLength(1);
    expect(changes[0][3]).toEqual({ ruleId: "toy.student", taxYear: YEAR, from: "yes", to: "no" });
  });

  it("audits and counts without a figure or a fact's value", async () => {
    const id = await person();
    await record(id, { [YEAR]: household(FACTS) }, [CARD.student]);
    for (const call of spies.logAudit.mock.calls)
      expect(Object.keys(call[3] as object).sort()).toEqual(["from", "ruleId", "taxYear", "to"]);
    expect(spies.track.mock.calls).toEqual([[id, "tax_finding_shown", { rule_id: "toy.student" }]]);
  });

  it("a shown card is said again for a change of outcome or a real rise, not for a small one", async () => {
    const id = await person();
    // Unknown first (no half-time answer), shown.
    const unknownFacts = FACTS.filter((f) => f.key !== "person.half_time");
    await record(id, { [YEAR]: household(unknownFacts) }, [CARD.student]);
    expect((await row(id, "toy.student")).shownOutcome).toBe("unknown");
    expect(spies.track).toHaveBeenCalledTimes(1);
    // Answered: unknown -> yes, said again.
    await record(id, { [YEAR]: household(FACTS) }, [CARD.student]);
    expect((await row(id, "toy.student")).shownOutcome).toBe("yes");
    expect(spies.track).toHaveBeenCalledTimes(2);
    // One child, then two (the high end doubles: said again), then back to one (a fall: not).
    await record(id, { [YEAR]: household(FACTS, 1) }, [CARD.child]);
    const one = await row(id, "toy.child");
    expect(spies.track).toHaveBeenCalledTimes(3);
    await record(id, { [YEAR]: household(FACTS, 2) }, [CARD.child]);
    expect((await row(id, "toy.child")).shownHighCents).toBe(one.amountHighCents * 2);
    expect(spies.track).toHaveBeenCalledTimes(4);
    await record(id, { [YEAR]: household(FACTS, 1) }, [CARD.child]);
    expect((await row(id, "toy.child")).shownHighCents).toBe(one.amountHighCents * 2);
    expect(spies.track).toHaveBeenCalledTimes(4);
  });

  it("a finding with no card out is stored but never marked shown", async () => {
    const id = await person();
    await record(id, { [YEAR]: household(FACTS) }, []);
    expect((await row(id, "toy.student")).shownOutcome).toBeNull();
    expect(spies.track).not.toHaveBeenCalled();
  });

  it("a new tax year is new rows, and a year with no IRS figures is skipped without a failure", async () => {
    const id = await person();
    await record(id, {
      2026: household(FACTS),
      2025: household(FACTS, 0, 2025),
      2024: household(FACTS, 0, 2024),
    });
    const stored = await rows(id);
    expect(new Set(stored.map((r) => r.taxYear))).toEqual(new Set([2025, 2026]));
    // The toy student rule applies to 2025 and 2026, the toy child rule to 2025, 2026 and 2027.
    expect(stored).toHaveLength(4);
  });

  it("keeps nothing for a trial person, and does not fail with no households", async () => {
    await record("trial_abc", { [YEAR]: household(FACTS) }, [CARD.student]);
    await record(await person(), undefined);
    expect(spies.track).not.toHaveBeenCalled();
    expect(spies.logAudit).not.toHaveBeenCalled();
  });

  it("two scans at once leave one row", async () => {
    const id = await person();
    const h = household(FACTS, 1);
    await Promise.all([record(id, { [YEAR]: h }), record(id, { [YEAR]: h })]);
    expect(await rows(id)).toHaveLength(2);
  });

  it("verdicts the record has moved on from are not written: a forgotten answer is not put back", async () => {
    const id = await person();
    const forgotten = household(FACTS.filter((f) => f.key !== "person.half_time"));
    // The scan read the household with the answer; by the time it writes, the answer is gone.
    await record(id, { [YEAR]: household(FACTS) }, [CARD.student], NOW, async () => forgotten);
    expect(await rows(id)).toHaveLength(0);
    expect(spies.logAudit).not.toHaveBeenCalled();
    expect(spies.track).not.toHaveBeenCalled();
  });

  it("a Forget between a scan's reading and its writing wins: nothing is left", async () => {
    const id = await person();
    await record(id, { [YEAR]: household(FACTS) });
    expect((await rows(id)).length).toBeGreaterThan(0);
    // A second scan has read the answer; Forget runs while it is still working, and the record it
    // reloads no longer has the fact.
    const stale = household(FACTS);
    const after = household(FACTS.filter((f) => f.key !== "filing.status"));
    await forgetToldRecord(id, "filing_status", { client, now: NOW });
    await record(id, { [YEAR]: stale }, [], NOW, async () => after);
    expect(await rows(id)).toHaveLength(0);
  });

  it("a Forget that lands between the re-read and the write is not overtaken (T14: the person lock)", async () => {
    const id = await person();
    const stale = household(FACTS);
    let forgetting: Promise<void> | undefined;
    // The scan's re-read comes back unchanged, and Forget starts at that very moment. Forget gets
    // 1.5 seconds to finish: without the lock it deletes (nothing yet), the scan writes after it and
    // the finding of a forgotten answer stays; with the lock Forget's delete waits for the write.
    await record(id, { [YEAR]: stale }, [], NOW, async () => {
      forgetting = forgetToldRecord(id, "filing_status", { client, now: NOW });
      await Promise.race([forgetting, new Promise((resolve) => setTimeout(resolve, 1_500))]);
      return stale;
    });
    await forgetting;
    // The scan did write (its audit line says so) and Forget deleted what it wrote.
    expect(spies.logAudit.mock.calls.some((c) => c[1] === "tax_finding_changed")).toBe(true);
    expect(await rows(id)).toHaveLength(0);
  });

  it("a failed audit line leaves the finding unwritten, so the next scan writes both", async () => {
    const id = await person();
    spies.logAudit.mockRejectedValueOnce(new Error("audit is down"));
    await record(id, { [YEAR]: household(FACTS) });
    expect(await rows(id)).toHaveLength(0);
    spies.logAudit.mockClear();
    await record(id, { [YEAR]: household(FACTS) });
    expect((await rows(id)).length).toBeGreaterThan(0);
    expect(spies.logAudit.mock.calls.filter((c) => c[1] === "tax_finding_changed")).toHaveLength(2);
  });

  it("Forget deletes every finding, in every year", async () => {
    const id = await person();
    await record(id, { 2025: household(FACTS, 0, 2025), 2026: household(FACTS) });
    expect((await rows(id)).length).toBeGreaterThan(0);
    await forgetToldRecord(id, "filing_status", { client, now: NOW });
    expect(await rows(id)).toHaveLength(0);
  });

  it("does not touch another person's findings", async () => {
    const a = await person();
    const b = await person();
    await record(a, { [YEAR]: household(FACTS) });
    await record(b, { [YEAR]: household(FACTS) });
    await forgetToldRecord(a, "all", { client, now: NOW });
    expect(await rows(a)).toHaveLength(0);
    expect((await rows(b)).length).toBeGreaterThan(0);
  });
});

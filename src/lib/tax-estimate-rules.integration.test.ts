import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
// Two toy rules stand in for the real ones (none yet), placed in the order.
vi.mock("@/planning/tax-engine/catalogue", async (orig) => {
  const real = await orig<typeof import("@/planning/tax-engine/catalogue")>();
  const toys = await import("@/planning/tax-engine/toy-rules");
  return {
    ...real,
    TAX_RULES: toys.TOY_RULES,
    CREDIT_ORDER: [
      { ruleId: "toy.student", line: "schedule3.3", label: "Toy student credit" },
      { ruleId: "toy.child", line: "1040.19", label: "Toy child credit" },
    ],
  };
});

import { createCheckPerson, deleteCheckPerson } from "@/lib/jane-agent/checks/person";
import { recordTaxFact } from "@/lib/tax-facts/write";
import { loadTaxEstimate } from "./tax-estimate";

// The estimate takes the rule engine's verdicts (Tax T13): the same household that a card reads gives
// the estimate its credit, the amount is the rule's own, and the day the person is asked on does not
// change it (3pm and 7pm Pacific are either side of UTC midnight).
const url = process.env.TEST_DATABASE_URL;
const THREE_PM = new Date("2026-11-05T23:00:00Z");
const SEVEN_PM = new Date("2026-11-06T03:00:00Z");

describe.runIf(url)("the estimate takes rule results", { timeout: 300_000 }, () => {
  let client: PrismaClient;
  // Empty until setup made the person: cleanup then has nothing to delete.
  let id = "";

  const tell = (
    key: "person.half_time" | "residency.status" | "filing.status",
    value: string | boolean,
  ) =>
    recordTaxFact(id, { key, value, taxYear: 2026, origin: "answer" }, { client, now: THREE_PM });

  beforeAll(async () => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    id = await createCheckPerson({ client, now: THREE_PM, person: "debt", ownAccount: true });
    await client.taxCorrection.create({
      data: { userId: id, year: 2026, kind: "wages", label: "Pay", cents: 3_000_000 },
    });
  });

  afterAll(async () => {
    if (id) await deleteCheckPerson(id, { client }).catch(() => {});
    await client.$disconnect();
  });

  it("counts a rule that says yes, names it, and does not move with the hour", async () => {
    await tell("residency.status", "citizen_or_green_card");
    await tell("filing.status", "single");
    await tell("person.half_time", true);
    const at3 = await loadTaxEstimate(id, { client, now: THREE_PM });
    const credits = at3.estimate.ruleCredits;
    const student = credits?.applied.find((a) => a.ruleId === "toy.student");
    expect(student, JSON.stringify(credits)).toBeDefined();
    expect(student!.amountCents).toBeGreaterThan(0);
    expect(at3.input.ruleResults?.length).toBeGreaterThan(0);
    expect(at3.assumptions.some((a) => a.startsWith("Credits Jane counted: Toy student"))).toBe(
      true,
    );
    const at7 = await loadTaxEstimate(id, { client, now: SEVEN_PM });
    expect(at7.estimate.ruleCredits?.applied).toEqual(credits?.applied);
    expect(at7.estimate.totalTaxCents).toBe(at3.estimate.totalTaxCents);
  });

  it("gives 2026 the same credits across the year's end (frozen 2026-12-31 to 2027-01-02)", async () => {
    await tell("person.half_time", true);
    const days = ["2026-12-31T08:00:00Z", "2027-01-01T08:00:00Z", "2027-01-02T08:00:00Z"];
    const seen = [];
    for (const d of days) {
      const v = await loadTaxEstimate(id, { client, now: new Date(d), year: 2026 });
      seen.push(v.estimate.ruleCredits?.applied);
    }
    expect(seen[0]?.length).toBeGreaterThan(0);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it("counts nothing for a rule that says no, and names no credit", async () => {
    await tell("person.half_time", false);
    // "no" settles it: nothing counted.
    const no = await loadTaxEstimate(id, { client, now: THREE_PM });
    expect(
      no.estimate.ruleCredits?.applied.find((a) => a.ruleId === "toy.student"),
    ).toBeUndefined();
    expect(no.assumptions.some((a) => a.startsWith("Credits Jane counted: Toy student"))).toBe(
      false,
    );
  });
});

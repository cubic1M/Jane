import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The ladder's "this is wrong" (Tax T24): saved through the existing corrections, the estimate read
// again at once, the before and after returned, and an undo that puts it back.
const who = vi.hoisted(() => ({ id: "", email: "ladder-actions@example.test" }));
vi.mock("@/lib/db", async () => {
  const { PrismaClient: Client } = await import("@/generated/prisma/client");
  const { PrismaPg: Adapter } = await import("@prisma/adapter-pg");
  return {
    db: new Client({ adapter: new Adapter({ connectionString: process.env.TEST_DATABASE_URL }) }),
  };
});
vi.mock("@/lib/session", () => ({ requireUser: async () => who }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { stubTestKeys } from "@/lib/__fixtures__/env";
import { createCheckPerson, deleteCheckPerson } from "@/lib/jane-agent/checks/person";
import { loadTaxEstimate } from "@/lib/tax-estimate";
import { buildLadder } from "@/lib/tax-ladder";
import { answerFilingAction, ladderFixAction, ladderUndoAction } from "./ladder-actions";

const url = process.env.TEST_DATABASE_URL;
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

describe.runIf(url)("the ladder's corrections", { timeout: 180_000 }, () => {
  let client: PrismaClient;

  beforeAll(async () => {
    stubTestKeys();
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    who.id = await createCheckPerson({ client, now: new Date(), person: "freelancer" });
  });
  afterAll(async () => {
    if (who.id) await deleteCheckPerson(who.id, { client }).catch(() => {});
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  it("leaving a payer out moves the estimate, shows before and after, and undo moves it back", async () => {
    const first = await loadTaxEstimate(who.id);
    const payer = first.soFar.payers[0];
    expect(payer).toBeDefined();
    const ladder = buildLadder(first);
    expect(ladder.rows.find((r) => r.id === "income")!.items.length).toBeGreaterThan(0);

    const fixed = await ladderFixAction(null, form({ kind: "not_income", payerKey: payer!.key }));
    expect(fixed?.ok).toBe(true);
    expect(fixed?.before?.totalTaxCents).toBe(first.estimate.totalTaxCents);
    const now = await loadTaxEstimate(who.id);
    expect(fixed?.after?.totalTaxCents).toBe(now.estimate.totalTaxCents);
    expect(now.soFar.payers.map((p) => p.key)).not.toContain(payer!.key);
    expect(now.corrections).toHaveLength(1);
    expect(buildLadder(now).rows.find((r) => r.id === "income")!.cents).toBeLessThanOrEqual(
      ladder.rows.find((r) => r.id === "income")!.cents,
    );

    const undone = await ladderUndoAction(null, form({ id: now.corrections[0]!.id }));
    expect(undone?.ok).toBe(true);
    const back = await loadTaxEstimate(who.id);
    expect(back.estimate.totalTaxCents).toBe(first.estimate.totalTaxCents);
    expect(undone?.after?.totalTaxCents).toBe(first.estimate.totalTaxCents);
  });

  it("a tax payment and a different amount are saved and counted", async () => {
    const before = await loadTaxEstimate(who.id);
    const paid = await ladderFixAction(null, form({ kind: "paid_federal", amount: "1,000" }));
    expect(paid?.ok).toBe(true);
    const after = await loadTaxEstimate(who.id);
    expect(after.estimate.paidCents).toBe(before.estimate.paidCents + 100_000);
    const wages = await ladderFixAction(null, form({ kind: "wages", amount: "40,000" }));
    expect(wages?.ok).toBe(true);
    expect(buildLadder(await loadTaxEstimate(who.id)).rows[0]!.items[0]!.cents).toBeGreaterThan(0);
  });

  it("refuses a bad amount and says why, saving nothing", async () => {
    const count = (await loadTaxEstimate(who.id)).corrections.length;
    const bad = await ladderFixAction(null, form({ kind: "deduction", amount: "lots" }));
    expect(bad).toMatchObject({ ok: false, message: "Enter an amount in dollars." });
    expect((await loadTaxEstimate(who.id)).corrections).toHaveLength(count);
  });

  it("how you file can be answered from the assumption and the estimate reads it", async () => {
    const bad = await answerFilingAction(null, form({ status: "royal" }));
    expect(bad?.ok).toBe(false);
    const done = await answerFilingAction(null, form({ status: "head_of_household" }));
    expect(done?.ok).toBe(true);
    const view = await loadTaxEstimate(who.id);
    expect(view.estimate.filingStatus).toBe("head_of_household");
    expect(view.soFar.filingStatusKnown).toBe(true);
  });
});

import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

const rescan = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/rescan-after-answer", () => ({ rescanAfterAnswer: rescan }));
vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { QUESTIONS } from "@/config/questions";
import { answerQuestion } from "@/lib/questions";

// An answer to a question runs the suggestion scan again (src/lib/rescan-after-answer.ts), so a
// credit's "can't tell yet" card follows the answer at once and does not wait for the night (tax
// roadmap T12, "when the engine re-runs"). answerQuestion reaches it through correctFact.

const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("answering a question rescans", () => {
  let client: PrismaClient;
  let userId: string;
  beforeAll(async () => {
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
    userId = (
      await client.user.create({
        data: { email: `questions-rescan-${crypto.randomUUID()}@example.com` },
      })
    ).id;
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: userId } });
    await client.$disconnect();
  });

  it("an answer rescans the person's suggestions", async () => {
    const spec = QUESTIONS.find((q) => q.fact === "filing_status") ?? QUESTIONS[0];
    const out = await answerQuestion(userId, spec.fact, 1, { client });
    expect(out.answered).toBe(true);
    expect(rescan).toHaveBeenCalledWith(userId, expect.anything());
  });

  it("a skip changes no fact, so it needs no rescan", async () => {
    rescan.mockClear();
    const spec = QUESTIONS.find((q) => q.fact === "tax_residency") ?? QUESTIONS[1];
    const out = await answerQuestion(userId, spec.fact, 99, { client });
    expect(out.answered).toBe(false);
    expect(rescan).not.toHaveBeenCalled();
  });
});

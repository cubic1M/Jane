import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));
vi.mock("@/lib/concierge-mode", () => ({
  conciergeMode: vi.fn(async () => true),
  onSampleDataOnly: vi.fn(async () => false),
}));
vi.mock("@/lib/agent/mail", async (original) => ({
  ...(await original<typeof import("@/lib/agent/mail")>()),
  mailMode: () => "simulated",
}));

import { findingOfType } from "@/lib/__fixtures__/findings";
import { loadAction } from "@/lib/agent/action";
import { agentStep } from "@/lib/agent/run";
import { CARD_SELECT, buildCard, cardHash } from "@/lib/cards";
import { recordDecision } from "@/lib/decisions";
import { acceptShop } from "@/lib/insurance/accept";
import { demoPartner } from "@/lib/insurance/demo-partner";
import { ensureDemoPolicies } from "@/lib/insurance/profile";
import { reshopPerson } from "@/lib/insurance/shop";
import { confirmInsuranceSwitches, startInsuranceSwitch } from "@/lib/insurance/switch";
import { log } from "@/lib/log";
import { toTeam } from "./choices";
import { advanceCase } from "./log";

// A record with something in it that a record may not hold never takes the case down with it: the
// event and the status are written, and the record is trimmed or left out.

const url = process.env.TEST_DATABASE_URL;
const BAD = "They said no, call 555-123-4567";

describe.runIf(url)("a move whose record fails its own check", { timeout: 60_000 }, () => {
  let client: PrismaClient;
  const created: string[] = [];
  const notify = vi.fn(async () => undefined);

  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url! }) });
  });
  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: created } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  async function person() {
    const user = await client.user.create({
      data: { email: `trim-${crypto.randomUUID()}@example.com`, name: "Alex Rivera" },
    });
    created.push(user.id);
    return user.id;
  }

  // A case the agent has written about and is waiting on.
  async function waiting() {
    const userId = await person();
    const f = findingOfType("duplicate_charge");
    const finding = await client.finding.create({
      data: {
        userId,
        type: f.type,
        key: `${f.key}-${crypto.randomUUID()}`,
        title: f.title,
        annualSavingsCents: f.annualSavingsCents,
        amountCents: f.amountCents,
        confidence: f.confidence,
        evidence: f.evidence as Prisma.InputJsonObject,
      },
      select: CARD_SELECT,
    });
    const { actionId } = await recordDecision(
      userId,
      { findingId: finding.id, choice: "yes", cardHash: cardHash(buildCard(finding)) },
      { client },
    );
    await agentStep(userId, actionId!, { client, notify });
    return { userId, actionId: actionId! };
  }

  const row = (id: string) => client.action.findUniqueOrThrow({ where: { id } });
  const lastEvent = (actionId: string) =>
    client.caseEvent.findFirstOrThrow({ where: { actionId }, orderBy: { seq: "desc" } });
  const recordOf = (actionId: string, eventSeq: number) =>
    client.caseDecision.findFirst({ where: { actionId, eventSeq } });
  const handOver = (userId: string, actionId: string, decision: ReturnType<typeof toTeam>) =>
    advanceCase(
      userId,
      actionId,
      { type: "handed_off", at: new Date(), why: "no_company" },
      { decision },
      client,
    );

  it("writes the event, the status and a trimmed record", async () => {
    const logged = vi.spyOn(log, "error");
    const { userId, actionId } = await waiting();
    const moved = await handOver(
      userId,
      actionId,
      toTeam("email", "no_company", { facts: { note: BAD } }),
    );
    expect(moved).not.toBeNull();
    expect(await row(actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
    const event = await lastEvent(actionId);
    expect(event.type).toBe("handed_off");
    const record = (await recordOf(actionId, event.seq))!;
    expect(record).toMatchObject({
      point: "next_step",
      chosen: "team",
      why: ["no_company", "record_trimmed"],
      facts: { kind: "email" },
    });
    expect(JSON.stringify(record)).not.toContain(BAD);
    expect(logged).toHaveBeenCalledWith("A decision record was trimmed", {
      actionId,
      key: "facts.note",
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain(BAD);
  });

  it("writes the event and the status with no record when none can be built", async () => {
    const logged = vi.spyOn(log, "error");
    const { userId, actionId } = await waiting();
    await handOver(userId, actionId, { ...toTeam("email", "no_company"), chosen: BAD });
    expect(await row(actionId)).toMatchObject({ status: "queued", agentState: "handed_off" });
    expect(await recordOf(actionId, (await lastEvent(actionId)).seq)).toBeNull();
    expect(logged).toHaveBeenCalledWith("A decision record couldn't be kept", {
      actionId,
      key: "chosen",
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain(BAD);
  });

  // The one value on a record that an outside company's code hands us unchecked.
  it("finishes a switch whose insurance partner answers with a sentence", async () => {
    const NOW = new Date("2026-10-19T16:00:00Z");
    const userId = await person();
    await client.plaidItem.create({
      data: { userId, plaidItemId: `demo-${crypto.randomUUID()}`, accessTokenEncrypted: "v1:x" },
    });
    await client.account.create({
      data: { userId, source: "plaid", name: "Checking", type: "depository", subtype: "checking" },
    });
    await ensureDemoPolicies(userId, { client, now: NOW });
    const [shop] = await reshopPerson(userId, { client, now: NOW });
    const { actionId } = await acceptShop(userId, shop!.id, { client, now: NOW });
    const partner = { ...demoPartner, paymentStatus: async () => BAD as "paid" };
    await startInsuranceSwitch(userId, (await loadAction(userId, actionId, client))!, {
      client,
      now: NOW,
      notify,
      partner,
    });
    await confirmInsuranceSwitches({
      client,
      now: new Date("2026-11-20T16:00:00Z"),
      notify,
      userId,
      partner,
    });
    expect((await row(actionId)).status).toBe("done");
    const event = await lastEvent(actionId);
    expect(event.type).toBe("switch_confirmed");
    const record = (await recordOf(actionId, event.seq))!;
    expect(record.why).toContain("record_trimmed");
    expect(JSON.stringify(record)).not.toContain(BAD);
  });
});

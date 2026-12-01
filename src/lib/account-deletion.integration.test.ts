import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import type { PlaidApi } from "plaid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";

vi.mock("@/lib/session", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), SYSTEM_ACTOR: { type: "system", id: null } }));

import { plaidApiError } from "@/data-sources/plaid/__fixtures__/plaid";
import { logAudit } from "@/lib/audit";
import { deleteAllData } from "./account-deletion";
import { encrypt } from "./crypto";
import { removePlaidItem } from "./plaid/remove";

// Runs against a real, migrated Postgres (see src/detection/engine.integration.test.ts).
const url = process.env.TEST_DATABASE_URL;

describe.runIf(url)("deleting data against a real database", () => {
  let client: PrismaClient;
  const itemRemove = vi.fn();
  const api = { itemRemove } as unknown as PlaidApi;
  const partners: string[] = [];

  beforeAll(() => {
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  });

  afterAll(async () => {
    await client.user.deleteMany({ where: { id: { in: partners } } });
    await client.$disconnect();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    itemRemove.mockReset().mockResolvedValue({ data: { request_id: "r" } });
    vi.mocked(logAudit).mockReset();
  });

  // A person with a row in every user-owned table.
  async function fullUser() {
    const suffix = crypto.randomUUID();
    const user = await client.user.create({ data: { email: `delete-${suffix}@example.com` } });
    const userId = user.id;
    const item = await client.plaidItem.create({
      data: {
        userId,
        plaidItemId: `item-${suffix}`,
        accessTokenEncrypted: encrypt(`access-${suffix}`),
      },
    });
    const account = await client.account.create({
      data: {
        userId,
        source: "plaid",
        itemId: item.id,
        plaidAccountId: `acc-${suffix}`,
        name: "Checking",
        type: "depository",
        subtype: "checking",
      },
    });
    const csv = await client.account.create({
      data: { userId, source: "csv", name: "Card", type: "credit", subtype: "credit card" },
    });
    await client.transaction.create({
      data: {
        userId,
        accountId: account.id,
        source: "plaid",
        plaidTransactionId: `t-${suffix}`,
        date: new Date(),
        amountCents: 100,
        description: "X",
      },
    });
    await client.transaction.create({
      data: {
        userId,
        accountId: csv.id,
        source: "csv",
        dedupeKey: "k",
        date: new Date(),
        amountCents: 100,
        description: "Y",
      },
    });
    await client.recurringStream.create({
      data: {
        userId,
        accountId: account.id,
        plaidStreamId: `s-${suffix}`,
        frequency: "MONTHLY",
        lastAmountCents: 1,
        averageAmountCents: 1,
        status: "MATURE",
      },
    });
    const finding = await client.finding.create({
      data: { userId, type: "bank_fees", key: "k", title: "Fees", confidence: "high" },
    });
    const decision = await client.decision.create({
      data: { userId, findingId: finding.id, choice: "yes", cardSnapshot: {} },
    });
    // Jane's 24/7 engine: when the finding arrived, and what a market change could help with.
    await client.findingArrival.create({
      data: {
        userId,
        findingId: finding.id,
        trigger: "webhook",
        triggerAt: new Date(),
        foundAt: new Date(),
        latencyMs: 300,
        notice: "posted",
      },
    });
    await client.offerWatch.create({
      data: { userId, target: "savings", idleCents: 2_000_000, rateBps: 50 },
    });
    await client.action.create({
      data: { userId, decisionId: decision.id, type: "recover_bank_fees" },
    });
    await client.digest.create({
      data: { userId, weekStart: new Date("2026-10-19"), payload: {} },
    });
    await client.membershipIntent.create({ data: { userId, kind: "reserve" } });
    await client.analyticsEvent.create({ data: { userId, name: "report_viewed" } });
    // The beta's activity log.
    await client.activityEvent.create({
      data: { userId, visitId: "visit12345", kind: "click", path: "/home", label: "Cancel" },
    });
    await client.merchantCategory.create({
      data: {
        userId,
        merchantKey: "m",
        pfcPrimary: "OTHER",
        pfcDetailed: "OTHER_OTHER",
        source: "llm",
      },
    });
    await client.subscriptionCheck.create({
      data: { userId, merchantKey: "m", isSubscription: true, model: "x", promptVersion: "v" },
    });
    await client.alert.create({
      data: { userId, type: "fee_charged", key: "tx_1", title: "Fee", body: "b" },
    });
    const partner = await client.referralPartner.upsert({
      where: { key: "deletion-test-partner" },
      create: {
        key: "deletion-test-partner",
        name: "Test Partner",
        actionType: "move_idle_cash",
        disclosure: "We may earn a fee.",
        referralUrl: "https://example.com",
      },
      update: {},
      select: { id: true },
    });
    await client.referralConversion.create({
      data: { partnerId: partner.id, userId, amountCents: 4_000 },
    });
    const snapshotAccount = await client.account.findFirstOrThrow({ where: { userId } });
    await client.balanceSnapshot.create({
      data: {
        userId,
        accountId: snapshotAccount.id,
        date: new Date("2026-10-01"),
        balanceCents: 100,
      },
    });
    await client.checkIn.create({
      data: { userId, month: "2026-09", summary: "s", source: "template" },
    });
    await client.savingsGoal.create({
      data: { userId, name: "Trip", targetCents: 200_000, targetDate: new Date("2027-06-01") },
    });
    await client.budget.create({
      data: { userId, category: "Food and drink", amountCents: 40_000 },
    });
    await client.pushSubscription.create({
      data: { userId, endpoint: `https://push.example/${suffix}`, p256dh: "p", auth: "a" },
    });
    const household = await client.household.create({ select: { id: true } });
    await client.householdMember.create({ data: { householdId: household.id, userId } });
    await client.householdInvite.create({
      data: {
        householdId: household.id,
        userId,
        email: `partner-${suffix}@example.com`,
        tokenHash: `hash-${suffix}`,
        expiresAt: new Date(Date.now() + 1e9),
      },
    });
    // A partner who stays in the household, and a shared bill between them.
    const spouse = await client.user.create({ data: { email: `partner-${suffix}@example.org` } });
    partners.push(spouse.id);
    await client.householdMember.create({
      data: { householdId: household.id, userId: spouse.id },
    });
    await client.sharedCharge.create({
      data: {
        householdId: household.id,
        transactionId: `tx-${suffix}`,
        payerId: userId,
        amountCents: 10_000,
        partnerShareBps: 5_000,
        userId,
      },
    });
    await client.settlement.create({
      data: {
        householdId: household.id,
        fromUserId: spouse.id,
        toUserId: userId,
        amountCents: 5_000,
        userId,
      },
    });
    await client.askConversation.create({
      data: {
        userId,
        title: "Food spending?",
        messages: { create: [{ userId, role: "user", content: "Food spending?" }] },
      },
    });
    await client.session.create({
      data: { userId, sessionToken: `sess-${suffix}`, expires: new Date(Date.now() + 1e9) },
    });
    await client.authAccount.create({
      data: { userId, type: "oauth", provider: "google", providerAccountId: `g-${suffix}` },
    });
    await client.mfaBackupCode.create({ data: { userId, codeHash: `hash-${suffix}` } });
    await client.standingRule.create({
      data: { userId, key: "recover_bank_fees", monthlyLimit: 3 },
    });
    await client.planProposal.create({
      data: { userId, key: "goal:emergency_fund", kind: "goal", payload: {} },
    });
    await client.planLink.create({
      data: { userId, tokenHash: `hash-link-${suffix}`, items: [], expiresAt: new Date() },
    });
    await client.deadline.create({
      data: { userId, title: "FSA deadline", dueOn: new Date("2026-12-31"), kind: "fsa" },
    });
    await client.janeMessage.create({
      data: { userId, kind: "brief", body: "Good morning", dedupeKey: "brief:2026-10-18" },
    });
    await client.janePreference.create({
      data: { userId, kind: "fact", key: "payday", label: "Payday is the 15th" },
    });
    await client.taxProfile.create({
      data: { userId, filingStatus: "single", answered: ["filingStatus"] },
    });
    await client.taxTag.create({ data: { userId, merchantKey: "staples", tag: "work" } });
    await client.taxForm.create({
      data: { userId, year: 2026, key: "w2:acme", receivedAt: new Date("2027-02-01") },
    });
    await client.taxReturn.create({
      data: {
        userId,
        year: 2026,
        partner: "demo",
        partnerReturnId: "r",
        status: "ready_for_review",
        package: {},
        preview: {},
      },
    });
    const agentAction = await client.action.findFirstOrThrow({ where: { userId } });
    await client.agentMessage.create({
      data: {
        userId,
        actionId: agentAction.id,
        direction: "outbound",
        toAddress: "support@company.example",
        fromAddress: "agent@jane.test",
        subject: "Refund",
        body: "Please refund.",
      },
    });
    await client.ownedAsset.create({
      data: { userId, kind: "home", name: "House", valueCents: 1, valuedOn: new Date() },
    });
    await client.document.create({
      data: {
        userId,
        kind: "receipt",
        fileName: "receipt.pdf",
        contentType: "application/pdf",
        sizeBytes: 9,
        encryptedBytes: Buffer.from("encrypted"),
      },
    });
    return { userId, itemId: item.id, accessToken: `access-${suffix}` };
  }

  async function rowsFor(userId: string) {
    const where = { where: { userId } };
    return {
      users: await client.user.count({ where: { id: userId } }),
      plaidItems: await client.plaidItem.count(where),
      accounts: await client.account.count(where),
      transactions: await client.transaction.count(where),
      recurringStreams: await client.recurringStream.count(where),
      findings: await client.finding.count(where),
      decisions: await client.decision.count(where),
      actions: await client.action.count(where),
      digests: await client.digest.count(where),
      membershipIntents: await client.membershipIntent.count(where),
      analyticsEvents: await client.analyticsEvent.count(where),
      activityEvents: await client.activityEvent.count(where),
      merchantCategories: await client.merchantCategory.count(where),
      subscriptionChecks: await client.subscriptionCheck.count(where),
      alerts: await client.alert.count(where),
      askConversations: await client.askConversation.count(where),
      askMessages: await client.askMessage.count(where),
      householdMembers: await client.householdMember.count(where),
      householdInvites: await client.householdInvite.count(where),
      pushSubscriptions: await client.pushSubscription.count(where),
      referralConversions: await client.referralConversion.count(where),
      budgets: await client.budget.count(where),
      savingsGoals: await client.savingsGoal.count(where),
      balanceSnapshots: await client.balanceSnapshot.count(where),
      checkIns: await client.checkIn.count(where),
      sharedCharges: await client.sharedCharge.count(where),
      settlements: await client.settlement.count(where),
      sessions: await client.session.count(where),
      authAccounts: await client.authAccount.count(where),
      mfaBackupCodes: await client.mfaBackupCode.count(where),
      standingRules: await client.standingRule.count(where),
      janeMessages: await client.janeMessage.count(where),
      janePreferences: await client.janePreference.count(where),
      agentMessages: await client.agentMessage.count(where),
      planProposals: await client.planProposal.count(where),
      planLinks: await client.planLink.count(where),
      ownedAssets: await client.ownedAsset.count(where),
      documents: await client.document.count(where),
      deadlines: await client.deadline.count(where),
      taxProfiles: await client.taxProfile.count(where),
      taxTags: await client.taxTag.count(where),
      taxForms: await client.taxForm.count(where),
      taxReturns: await client.taxReturn.count(where),
      findingArrivals: await client.findingArrival.count(where),
      offerWatches: await client.offerWatch.count(where),
    };
  }

  it("removes every Plaid item at Plaid, then leaves no rows for the user", async () => {
    const { userId, accessToken } = await fullUser();
    expect(Object.values(await rowsFor(userId)).every((n) => n > 0)).toBe(true);
    // The closed beta's lists, keyed by email: the invite they used and a waitlist entry.
    const { email } = await client.user.findUniqueOrThrow({ where: { id: userId } });
    const invite = await client.inviteCode.create({
      data: { code: `DEL${crypto.randomUUID().slice(0, 9)}`, maxUses: 1, uses: 1 },
    });
    await client.betaAccess.create({ data: { email, inviteCodeId: invite.id } });
    await client.waitlistEntry.create({ data: { email } });

    await deleteAllData(userId, { client, api });
    expect(await client.betaAccess.count({ where: { email } })).toBe(0);
    expect(await client.waitlistEntry.count({ where: { email } })).toBe(0);
    await client.inviteCode.delete({ where: { id: invite.id } });

    expect(itemRemove).toHaveBeenCalledWith({ access_token: accessToken });
    expect(Object.values(await rowsFor(userId)).every((n) => n === 0)).toBe(true);
    expect(logAudit).toHaveBeenCalledWith(
      { type: "user", id: userId },
      "user_data_deleted",
      { type: "user", id: userId },
      { plaid_items_removed: 1 },
      // Written inside the deletion's own transaction.
      { tx: expect.anything() },
    );
  });

  // The one who stays isn't touched by someone else's deletion: their sharing ends when they next
  // invite someone (src/lib/household.ts), so no partner's action writes to their rows.
  it("leaves the remaining partner's rows alone", async () => {
    const stay = await client.user.create({
      data: { email: `stay-${crypto.randomUUID()}@example.com` },
    });
    const gone = await client.user.create({
      data: { email: `gone-${crypto.randomUUID()}@example.com` },
    });
    const household = await client.household.create({ select: { id: true } });
    await client.householdMember.createMany({
      data: [stay, gone].map((u) => ({ householdId: household.id, userId: u.id })),
    });
    await client.account.create({
      data: {
        userId: stay.id,
        source: "csv",
        name: "Joint",
        type: "depository",
        currentBalanceCents: 100,
        sharedWithHousehold: true,
      },
    });
    await deleteAllData(gone.id, { client, api: { itemRemove: vi.fn() } as never });
    expect(
      await client.account.count({ where: { userId: stay.id, sharedWithHousehold: true } }),
    ).toBe(1);
    await client.user.delete({ where: { id: stay.id } });
    await client.household.deleteMany({ where: { id: household.id } });
  });

  // /privacy: only a record that the deletion happened stays. Details like a medical provider did too.
  it("takes the person's audit history, leaving the security log", async () => {
    const userId = (
      await client.user.create({ data: { email: `audit-${crypto.randomUUID()}@example.com` } })
    ).id;
    const entry = (event: string) => ({
      actorId: userId,
      actorType: "user" as const,
      event,
      targetType: "user",
      targetId: userId,
      metadata: {},
    });
    await client.auditLog.create({
      data: { ...entry("medical_request_sent"), metadata: { provider: "A Made Up Clinic" } },
    });
    await client.auditLog.create({ data: entry("tax_tag_changed") });
    await client.auditLog.create({ data: entry("user_signed_in") });
    // Written by the system about them: the id is in the details.
    await client.auditLog.create({
      data: {
        actorType: "system",
        event: "agent_message_sent",
        targetType: "action",
        targetId: `action-${userId}`,
        metadata: { user_id: userId },
      },
    });
    // What they did as the team stays: deleting an account can't erase an admin's trail.
    const asTeam = { ...entry("admin_viewed_keys"), actorType: "admin" as const };
    await client.auditLog.create({ data: asTeam });

    await deleteAllData(userId, { client, api: { itemRemove: vi.fn() } as never });

    const left = await client.auditLog.findMany({
      where: { actorId: userId },
      select: { event: true },
    });
    expect(left.map((r) => r.event).sort()).toEqual(["admin_viewed_keys", "user_signed_in"]);
    expect(await client.auditLog.count({ where: { targetId: `action-${userId}` } })).toBe(0);
    await client.auditLog.deleteMany({ where: { actorId: userId } });
  });

  // Debugger 11-03: a walk found the email surviving deletion in rate_limits ("auth:email:..."), though
  // /privacy says "You can delete everything". This reads every text column of every table, so a new
  // table that keeps an email is caught too. Ids stay in the access log and a job still running, on purpose: an
  // id on its own says nothing about the person once their row is gone.
  it("leaves the person's email nowhere in the database", async () => {
    const email = `gone-${crypto.randomUUID()}@example.com`;
    const user = await client.user.create({ data: { email } });
    await client.rateLimit.create({
      data: { key: `auth:email:${email}`, windowStart: new Date(), count: 1 },
    });
    await client.rateLimit.create({
      data: { key: `plaid:${user.id}`, windowStart: new Date(), count: 1 },
    });
    // A tap on one of their messages, keyed by person and message (debugger 11-05).
    await client.rateLimit.create({
      data: { key: `chatTapInFlight:${user.id}:msg1`, windowStart: new Date(), count: 1 },
    });
    await deleteAllData(user.id, { client, api });

    const columns = await client.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'json')`;
    const left: string[] = [];
    for (const { table_name, column_name } of columns) {
      const rows = await client.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${table_name}" WHERE "${column_name}"::text LIKE $1`,
        `%${email}%`,
      );
      if (rows[0].n > 0) left.push(`${table_name}.${column_name}`);
    }
    expect(left).toEqual([]);
    expect(await client.rateLimit.count({ where: { key: `plaid:${user.id}` } })).toBe(0);
    expect(await client.rateLimit.count({ where: { key: { contains: user.id } } })).toBe(0);
  });

  it("deletes nothing if Plaid can't remove an item, so the person can retry", async () => {
    const { userId } = await fullUser();
    itemRemove.mockRejectedValue(plaidApiError("INTERNAL_SERVER_ERROR", 500));

    await expect(deleteAllData(userId, { client, api })).rejects.toThrow();

    expect((await rowsFor(userId)).users).toBe(1);
    expect((await rowsFor(userId)).plaidItems).toBe(1);
    await client.user.delete({ where: { id: userId } });
  });

  it("deletes nothing if a bank was linked during the delete, so it isn't left running at Plaid", async () => {
    const { userId } = await fullUser();
    itemRemove.mockImplementationOnce(async () => {
      await client.plaidItem.create({
        data: {
          userId,
          plaidItemId: `late-${crypto.randomUUID()}`,
          accessTokenEncrypted: encrypt("access-sandbox-late"),
        },
      });
      return { data: {} };
    });

    await expect(deleteAllData(userId, { client, api })).rejects.toThrow();
    expect((await rowsFor(userId)).users).toBe(1);
    expect(await client.plaidItem.count({ where: { userId } })).toBeGreaterThan(0);

    // Trying again removes it at Plaid, and the rest.
    itemRemove.mockClear();
    await deleteAllData(userId, { client, api });
    expect(itemRemove).toHaveBeenCalled();
    expect((await rowsFor(userId)).users).toBe(0);
  });

  it("takes their finished and waiting jobs, whose rows hold their id and any error text", async () => {
    const { userId } = await fullUser();
    const payload = { userId };
    const finished = await client.job.create({
      data: {
        kind: "explain_findings",
        payload,
        status: "failed",
        lastError: "something of theirs",
      },
    });
    const running = await client.job.create({
      data: { kind: "explain_findings", payload, status: "running" },
    });
    await deleteAllData(userId, { client, api });
    expect(await client.job.count({ where: { id: finished.id } })).toBe(0);
    // A runner has it: it ends as "person gone" (src/lib/jobs.ts).
    expect(await client.job.count({ where: { id: running.id } })).toBe(1);
    await client.job.delete({ where: { id: running.id } });
  });

  // The Robinhood link was removed; a connection the old code saved (tokens sealed, an account
  // read through it) still goes with "delete everything".
  it("takes an old Robinhood connection and the accounts read through it", async () => {
    const { userId } = await fullUser();
    const connection = await client.robinhoodConnection.create({
      data: { userId, secretsEncrypted: "sealed", clientId: "old-client" },
    });
    const account = await client.account.create({
      data: {
        userId,
        source: "robinhood",
        robinhoodConnectionId: connection.id,
        plaidAccountId: `rh-${crypto.randomUUID()}`,
        name: "Individual",
        type: "investment",
      },
    });
    await deleteAllData(userId, { client, api });
    expect(await client.robinhoodConnection.count({ where: { userId } })).toBe(0);
    expect(await client.account.count({ where: { id: account.id } })).toBe(0);
  });

  // The partner connectors were removed; rows the old code wrote (a prepared manual payment, its
  // consent, a queued job for it) are still deleted with the person.
  it("takes the rows the removed connectors wrote: a prepared payment, its consent and a queued job", async () => {
    const { userId } = await fullUser();
    const action = await client.connectorAction.create({
      data: {
        userId,
        connectorId: "manual_bill_pay",
        kind: "pay_bill",
        status: "awaiting_yes",
        amountCents: 12_000,
        summary: "Pay the bill yourself",
        steps: [],
        details: {},
        fingerprint: "f",
        idempotencyKey: `bill:${userId}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const consent = await client.connectorConsent.create({
      data: { userId, connectorId: "manual_bill_pay", scopes: [] },
    });
    const queued = await client.job.create({
      data: { kind: "connector_execute", payload: { userId, actionId: action.id } },
    });
    await deleteAllData(userId, { client, api });
    expect(await client.connectorAction.count({ where: { id: action.id } })).toBe(0);
    expect(await client.connectorConsent.count({ where: { id: consent.id } })).toBe(0);
    expect(await client.job.count({ where: { id: queued.id } })).toBe(0);
  });

  it("treats an item Plaid no longer knows as removed", async () => {
    const { userId, itemId } = await fullUser();
    itemRemove.mockRejectedValue(plaidApiError("ITEM_NOT_FOUND"));

    await removePlaidItem(userId, itemId, "user_disconnected", { client, api });

    const rows = await rowsFor(userId);
    expect(rows).toMatchObject({ plaidItems: 0, recurringStreams: 0, users: 1 });
    // The CSV account and its transaction stay; only the bank's data goes.
    expect(rows.accounts).toBe(1);
    expect(rows.transactions).toBe(1);
    await client.user.delete({ where: { id: userId } });
  });
});

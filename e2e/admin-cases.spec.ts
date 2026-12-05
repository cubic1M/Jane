import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// The team's view of an agent case: its timeline on the action's page, and what is next on the
// queue, with a mark where nothing will wake it. Anyone else gets a 404 and nothing of it.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(120_000);

// A person's approved request the agent has written about and now waits on, with nothing set to
// wake it: seeded as rows, as the agent leaves them.
async function stuckCase(userId: string) {
  const id = `e2ecase${crypto.randomUUID().replaceAll("-", "")}`;
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO findings (id, user_id, type, key, title, confidence, annual_savings_cents,
         status, updated_at)
       VALUES ($1, $2, 'duplicate_charge', $1, 'Charged twice at Gadget Shop', 'high', 4999,
         'in_progress', now())`,
      [`f${id}`, userId],
    );
    await client.query(
      `INSERT INTO decisions (id, finding_id, user_id, choice, card_snapshot)
       VALUES ($1, $2, $3, 'yes', $4)`,
      [
        `d${id}`,
        `f${id}`,
        userId,
        JSON.stringify({
          title: `Charged twice at Gadget Shop (${id})`,
          actionType: "request_refund",
          findingType: "duplicate_charge",
          explanation: "Two charges.",
          whatChanges: "Jane asks for one back.",
          giveUp: "Nothing.",
          annualSavingsCents: 4999,
          evidence: [],
        }),
      ],
    );
    await client.query(
      `INSERT INTO actions (id, user_id, decision_id, type, status, agent_state, updated_at)
       VALUES ($1, $2, $3, 'request_refund', 'in_progress', 'waiting_reply', now())`,
      [id, userId, `d${id}`],
    );
    const log = [
      ["started", null, { fromStatus: "queued", fromAgent: null }],
      ["request_due", "email", {}],
      ["request_sent", "email", { messageId: `m${id}` }],
    ] as const;
    for (const [i, [type, channel, payload]] of log.entries()) {
      await client.query(
        `INSERT INTO case_events (id, action_id, user_id, seq, type, channel, payload, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $1)`,
        [`e${i}${id}`, id, userId, i + 1, type, channel, JSON.stringify(payload)],
      );
    }
  } finally {
    await client.end();
  }
  return id;
}

const people: string[] = [];
test.afterEach(async () => {
  for (const userId of people.splice(0)) await deleteUser(userId);
});

test("an admin reads a case's timeline and sees that nothing will wake it @critical", async ({
  context,
  page,
  baseURL,
}) => {
  const person = await signedInUser("user");
  const admin = await signedInUser("admin");
  people.push(person.userId, admin.userId);
  const actionId = await stuckCase(person.userId);
  await signInWith(context, admin.sessionToken, baseURL);

  await page.goto(`/admin/actions/${actionId}`);
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline.getByRole("listitem")).toHaveText([
    /The agent took it on/,
    /Decided to write to the company.*Email/,
    /Sent the request.*Email.*Message/,
  ]);

  await page.goto("/admin/queue");
  const card = page.locator("[data-agent-cases]").getByRole("link").filter({ hasText: actionId });
  await expect(card).toContainText("Last: Sent the request");
  await expect(card).toContainText("Next: No wake-up set");
});

test("anyone else gets a 404 and nothing of the case @critical", async ({
  context,
  page,
  baseURL,
}) => {
  const person = await signedInUser("user");
  people.push(person.userId);
  const actionId = await stuckCase(person.userId);
  await signInWith(context, person.sessionToken, baseURL);

  for (const path of [`/admin/actions/${actionId}`, "/admin/queue"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByText("Sent the request")).toHaveCount(0);
  }
});

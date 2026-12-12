import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// The team opens a row of a case's timeline to see what was decided, and steps through the case.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(120_000);

// A request the agent decided to write about, with the record of that choice; the event before it
// is from before records were kept.
async function decidedCase(userId: string) {
  const id = `e2edecided${crypto.randomUUID().replaceAll("-", "")}`;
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
          title: "Charged twice at Gadget Shop",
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
       VALUES ($1, $2, $3, 'request_refund', 'queued', 'working', now())`,
      [id, userId, `d${id}`],
    );
    const log = [
      ["started", null, { fromStatus: "queued", fromAgent: null }],
      ["request_due", "email", {}],
    ] as const;
    for (const [i, [type, channel, payload]] of log.entries()) {
      await client.query(
        `INSERT INTO case_events (id, action_id, user_id, seq, type, channel, payload, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $1)`,
        [`e${i}${id}`, id, userId, i + 1, type, channel, JSON.stringify(payload)],
      );
    }
    await client.query(
      `INSERT INTO case_decisions (id, action_id, user_id, seq, point, options, chosen, why,
         decided_by, facts, event_seq)
       VALUES ($1, $2, $3, 1, 'next_step', $4, 'email', '["can_write_to_them"]', 'code',
         '{"kind":"email"}', 2)`,
      [
        `c${id}`,
        id,
        userId,
        JSON.stringify([
          { code: "email", open: true, blockedBy: null },
          { code: "team", open: false, blockedBy: "jane_can_do_it" },
        ]),
      ],
    );
  } finally {
    await client.end();
  }
  return id;
}

const people: string[] = [];
test.afterEach(async () => {
  for (const userId of people.splice(0)) await deleteUser(userId);
});

test("an admin opens what was decided and steps through the case", async ({
  context,
  page,
  baseURL,
}) => {
  const person = await signedInUser("user");
  const admin = await signedInUser("admin");
  people.push(person.userId, admin.userId);
  const actionId = await decidedCase(person.userId);
  await signInWith(context, admin.sessionToken, baseURL);

  await page.goto(`/admin/actions/${actionId}`);
  const timeline = page.getByRole("region", { name: "Timeline" });
  const next = timeline.getByRole("button", { name: "Next" });
  // The first row: what changed, and that no record of the choice was kept.
  await expect(async () => {
    await next.click();
    await expect(timeline.getByText("1 of 2")).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await expect(timeline.getByText("No record was kept of this decision.")).toBeVisible();
  await expect(timeline.getByText("An approved request goes to Jane.")).toBeVisible();

  await next.click();
  await expect(timeline.getByRole("heading", { name: "How should this be done?" })).toBeVisible();
  const options = timeline.getByRole("list", { name: "Options" }).getByRole("listitem");
  await expect(options).toHaveText([
    /Email the company.*Chosen/,
    /Pass it to the team.*Ruled out: Jane can do it itself/,
  ]);
  await expect(next).toBeDisabled();

  await timeline.getByRole("button", { name: "Previous" }).click();
  await expect(timeline.getByText("1 of 2")).toBeVisible();
});

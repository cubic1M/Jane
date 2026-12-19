import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// Who can act on your account (/settings/connections, spec step 309): an AI's grant shows its
// words, limits, end date and last use; a move it proposed waits for the person's yes with its
// exact amount; one tap on Revoke takes the grant back and cancels the move. Seeded as rows: no
// grant screen exists yet (step 307), and the permission core is off, so there's no yes to give
// here, only Cancel and Revoke, which always work.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(120_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

const WORDS = "TEST ONLY: stand-in for the grant screen's words.";

// An AI's grant (connector_consents, kind grant) and a move it proposed, waiting for a yes.
async function withGrantAndMove(id: string) {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  const grantId = `cc${crypto.randomUUID().replaceAll("-", "")}`;
  try {
    await client.query(
      `INSERT INTO connector_consents (id, user_id, connector_id, kind, grantee, scopes, granted_at,
         shown_text, text_version, max_move_cents, max_day_cents, max_moves_per_day, expires_at)
       VALUES ($1, $2, 'account', 'grant', 'claude.ai', ARRAY['move_own_money'],
         now() - interval '1 day', $3, 'test-1', 5000, 10000, 2, now() + interval '30 days')`,
      [grantId, id, WORDS],
    );
    await client.query(
      `INSERT INTO connector_actions (id, user_id, connector_id, kind, status, amount_cents, summary,
         steps, details, fingerprint, idempotency_key, simulated, grant_id, expires_at, created_at,
         updated_at)
       VALUES ($1, $2, 'fake_sandbox', 'move_own_money', 'awaiting_yes', 2500,
         'Move $25.00 to Savings', $3, '{}', 'f', $4, true, $5, now() + interval '3 days',
         now() - interval '1 hour', now())`,
      [
        `ca${crypto.randomUUID().replaceAll("-", "")}`,
        id,
        JSON.stringify([
          { label: "Move to", value: "Savings" },
          { label: "Amount", value: "$25.00" },
        ]),
        `e2e:${crypto.randomUUID()}`,
        grantId,
      ],
    );
  } finally {
    await client.end();
  }
}

test("an AI's grant shows its words, limits and last use, and Revoke cancels the move it proposed", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await withGrantAndMove(userId);
  await signInWith(context, user.sessionToken, baseURL);

  await page.goto("/settings/connections");
  await expect(
    page.getByRole("heading", { level: 1, name: "Who can act on your account" }),
  ).toBeVisible({ timeout: 60_000 });

  const grant = page.locator("[data-grant]");
  await expect(grant).toHaveCount(1);
  await expect(grant).toContainText("claude.ai");
  await expect(grant).toContainText("Until");
  await expect(grant).toContainText(
    "Up to $50.00 a move and $100.00 a day, at most 2 moves a day.",
  );
  await expect(grant).toContainText("Last used");
  await expect(grant).toContainText(
    "Move money between your own accounts, after your yes on that move",
  );
  await grant.getByText("What you agreed to").click();
  await expect(grant.getByText(WORDS)).toBeVisible();

  const move = page.locator("[data-action]");
  await expect(move).toContainText("Move $25.00 to Savings");
  await expect(move).toContainText("Proposed by claude.ai.");
  await expect(move).toContainText("Waiting for your yes on $25.00.");

  // One tap. A tap before the page has hydrated can be lost, so tap again only while the button is
  // still there.
  const revoke = grant.getByRole("button", { name: /^Revoke/ });
  await expect(async () => {
    if ((await revoke.count()) > 0) await revoke.click({ timeout: 5_000 });
    await expect(page.locator("[data-grant]")).toHaveCount(0, { timeout: 15_000 });
  }).toPass({ timeout: 60_000 });

  await page.reload();
  await expect(page.locator("[data-grant]")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Revoked" })).toBeVisible();
  await expect(page.getByText(/^claude\.ai: allowed .*, revoked /)).toBeVisible();
  await expect(page.locator("[data-action]")).toContainText("Cancelled.");
  await expect(page.locator("[data-action]")).not.toContainText("Waiting for your yes");
});

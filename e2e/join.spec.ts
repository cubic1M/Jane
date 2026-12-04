import { createHash } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { Configuration, PlaidApi, PlaidEnvironments, Products } from "plaid";
import { E2E_AUTH_SECRET, E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// The one-page sign-up for the texting loop (/join): sign in and come back, a number, two boxes,
// then the bank link. Plaid's own window is stood in for; its public token is a real Plaid Sandbox
// one when PLAID_CLIENT_ID and PLAID_SECRET are given (CI has none).

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(180_000);

const PHONE_TYPED = "(650) 555-0123";
const PHONE_STORED = "+16505550123";
const SANDBOX = Boolean(
  process.env.PLAID_CLIENT_ID && process.env.PLAID_SECRET && process.env.PLAID_ENV !== "production",
);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
  userId = undefined;
});

async function rows<T>(sql: string, values: unknown[]): Promise<T[]> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows as T[];
  } finally {
    await client.end();
  }
}

const consents = (id: string) =>
  rows<{ kind: string; phone: string | null; text_version: string }>(
    `SELECT kind, phone, text_version FROM join_consents
     WHERE user_id = $1 AND revoked_at IS NULL ORDER BY kind`,
    [id],
  );

async function signIn(page: Page, baseURL: string | undefined, termsVersion?: null) {
  const user = await signedInUser("user", termsVersion === null ? { termsVersion } : {});
  userId = user.userId;
  await signInWith(page.context(), user.sessionToken, baseURL);
  return user.userId;
}

// Plaid's window, standing in: opening it succeeds at once with this public token.
const plaidWindow = (page: Page, publicToken: string) =>
  page.addInitScript((token) => {
    (window as unknown as { Plaid: unknown }).Plaid = {
      create: (config: { onSuccess: (t: string, m: object) => void }) => ({
        open: () => config.onSuccess(token, { institution: { name: "First Platypus Bank" } }),
      }),
    };
  }, publicToken);

async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

async function noSeriousViolations(page: Page) {
  const found = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(
    found.violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

async function fillAndTick(page: Page) {
  await page.getByLabel("Mobile number (US)").fill(PHONE_TYPED);
  await page.getByRole("checkbox", { name: /permission to contact companies/ }).check();
  await page.getByRole("checkbox", { name: /agree to get text messages/ }).check();
}

test("signed out, it offers the existing sign-up and sign-in", async ({ page }) => {
  await page.goto("/join");
  await expect(page.getByRole("heading", { level: 1, name: "Join Jane" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me a sign-up link" })).toBeVisible();
  await expect(page.locator('input[name="next"]')).toHaveValue("/join");
  await expect(page.getByRole("button", { name: "Link your bank" })).toHaveCount(0);
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/join?sign-in=1");
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
});

test("a sign-in link asked for here comes back here", async ({ page }) => {
  const user = await signedInUser("user");
  userId = user.userId;
  const email = `${user.userId}@example.test`;
  const token = `join-${user.userId}`;
  await rows(
    `INSERT INTO verification_tokens (identifier, token, expires)
     VALUES ($1, $2, now() + interval '1 hour')`,
    [email, createHash("sha256").update(`${token}${E2E_AUTH_SECRET}`).digest("hex")],
  );
  const query = new URLSearchParams({ callbackUrl: "/join", token, email });
  await page.goto(`/api/auth/callback/resend?${query}`);
  await page.getByRole("button", { name: "Open Jane" }).click();
  await expect(page).toHaveURL("/join");
  await expect(page.getByRole("button", { name: "Link your bank" })).toBeVisible();
});

test("someone not on the Terms accepts them here first", async ({ page, baseURL }) => {
  await signIn(page, baseURL, null);
  await page.goto("/join");
  await expect(page.getByLabel("Mobile number (US)")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "I agree to the Terms and Privacy Policy." }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Mobile number (US)")).toBeVisible();
});

test("the bank button waits for a number and both boxes, and consent is saved before the link", async ({
  page,
  baseURL,
}) => {
  const id = await signIn(page, baseURL);
  const atTokenRequest: number[] = [];
  await plaidWindow(page, "public-sandbox-stand-in");
  await page.route("**/api/plaid/link-token", async (route) => {
    atTokenRequest.push((await consents(id)).length);
    await route.fulfill({ json: { linkToken: "link-sandbox-stand-in" } });
  });
  // No Plaid keys needed: the bank the real exchange would save, saved here.
  await page.route("**/api/plaid/exchange", async (route) => {
    await rows(
      `INSERT INTO plaid_items (id, user_id, plaid_item_id, access_token_encrypted, updated_at)
       VALUES ($1, $2, $3, 'e2e', now())`,
      [`i${id}`, id, `e2e-item-${id}`],
    );
    await route.fulfill({ status: 201, json: { itemId: `i${id}` } });
  });

  await page.goto("/join");
  const bank = page.getByRole("button", { name: "Link your bank" });
  const phone = page.getByLabel("Mobile number (US)");
  const permission = page.getByRole("checkbox", { name: /permission to contact companies/ });
  const texts = page.getByRole("checkbox", { name: /agree to get text messages/ });
  await expect(phone).toBeEnabled();
  await expect(permission).not.toBeChecked();
  await expect(texts).not.toBeChecked();
  await expect(bank).toBeDisabled();
  // Beside a long sentence a box once shrank to a dot.
  for (const box of [permission, texts]) {
    expect((await box.boundingBox())!.width).toBeGreaterThanOrEqual(20);
  }
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  await phone.fill("555-0123");
  await permission.check();
  await texts.check();
  await expect(page.getByText("Enter a 10-digit US phone number.")).toBeVisible();
  await expect(bank).toBeDisabled();
  await phone.fill(PHONE_TYPED);
  await expect(bank).toBeEnabled();
  await texts.uncheck();
  await expect(bank).toBeDisabled();
  await permission.uncheck();
  await texts.check();
  await expect(bank).toBeDisabled();

  // The server asks the same of anyone who skips the page.
  const skipped = await page.request.post("/api/join/consent", {
    data: { phone: PHONE_TYPED, contact: true, texts: false },
  });
  expect(skipped.status()).toBe(400);
  expect(await consents(id)).toEqual([]);

  await permission.check();
  await bank.click();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible();
  expect(atTokenRequest).toEqual([2]);
  expect(await consents(id)).toMatchObject([
    { kind: "contact", phone: null },
    { kind: "texts", phone: PHONE_STORED },
  ]);

  // Worked out by the server, so it's still done on the next visit.
  await page.reload();
  await expect(page.getByText("will text you what it finds")).toBeVisible();
  await expect(page.getByLabel("Mobile number (US)")).toHaveCount(0);
  await noSeriousViolations(page);

  await expect
    .poll(async () =>
      (
        await rows<{ name: string }>(
          `SELECT DISTINCT name FROM analytics_events
           WHERE user_id = $1 AND name LIKE 'join_%' ORDER BY name`,
          [id],
        )
      ).map((r) => r.name),
    )
    .toEqual(["join_bank_linked", "join_consents_given", "join_viewed"]);
  // The beta's activity log saw the page too, and what was typed isn't in it.
  await expect
    .poll(async () => (await rows(`SELECT 1 FROM activity_events WHERE user_id = $1`, [id])).length)
    .toBeGreaterThan(0);
  const kept = await rows<{ row: string }>(
    `SELECT row_to_json(a)::text AS row FROM audit_log a WHERE actor_id = $1
     UNION ALL SELECT row_to_json(e)::text FROM analytics_events e WHERE user_id = $1
     UNION ALL SELECT row_to_json(v)::text FROM activity_events v WHERE user_id = $1`,
    [id],
  );
  expect(kept.map((k) => k.row).join()).not.toMatch(/555[^0-9]{0,2}0123/);
});

test("links a Plaid Sandbox bank through the real routes", async ({ page, baseURL }) => {
  test.skip(!SANDBOX, "needs Plaid Sandbox keys in PLAID_CLIENT_ID and PLAID_SECRET");
  const plaid = new PlaidApi(
    new Configuration({
      basePath: PlaidEnvironments.sandbox,
      baseOptions: {
        headers: {
          "PLAID-CLIENT-ID": process.env.PLAID_CLIENT_ID!,
          "PLAID-SECRET": process.env.PLAID_SECRET!,
        },
      },
    }),
  );
  const made = await plaid.sandboxPublicTokenCreate({
    institution_id: "ins_109508",
    initial_products: [Products.Transactions],
  });
  const id = await signIn(page, baseURL);
  await plaidWindow(page, made.data.public_token);

  await page.goto("/join");
  await fillAndTick(page);
  await page.getByRole("button", { name: "Link your bank" }).click();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible({ timeout: 60_000 });
  const items = await rows<{ access_token_encrypted: string }>(
    `SELECT access_token_encrypted FROM plaid_items WHERE user_id = $1`,
    [id],
  );
  expect(items).toHaveLength(1);
  expect(items[0]!.access_token_encrypted).not.toContain("access-sandbox");
  await page.reload();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible();
});

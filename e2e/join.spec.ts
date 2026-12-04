import { createHash } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { Configuration, PlaidApi, PlaidEnvironments, Products } from "plaid";
import { TERMS_VERSION } from "../src/config/legal";
import { E2E_AUTH_SECRET, E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// The one-page sign-up for the texting loop (/join): an email (no invite), a number, two boxes that
// also accept the Terms, then the bank link. Plaid's own window is stood in for; its public token is a real Plaid Sandbox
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

const terms = async (id: string) =>
  (
    await rows<{ terms_version: string | null }>(`SELECT terms_version FROM users WHERE id = $1`, [
      id,
    ])
  )[0]?.terms_version;

// Someone as /join leaves them: signed in, the Terms not yet accepted.
async function signIn(page: Page, baseURL: string | undefined) {
  const user = await signedInUser("user", { termsVersion: null });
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
  // The page fades in as it arrives (src/app/template.tsx): measured mid-fade, any grey fails.
  await page.emulateMedia({ reducedMotion: "reduce" });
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

// A sign-in link as Auth.js would have emailed it, opened and confirmed.
async function openLink(page: Page, email: string) {
  const token = `join-${crypto.randomUUID()}`;
  await rows(
    `INSERT INTO verification_tokens (identifier, token, expires)
     VALUES ($1, $2, now() + interval '1 hour')`,
    [email, createHash("sha256").update(`${token}${E2E_AUTH_SECRET}`).digest("hex")],
  );
  const query = new URLSearchParams({ callbackUrl: "/join", token, email });
  await page.goto(`/api/auth/callback/resend?${query}`);
  await page.getByRole("button", { name: "Open Jane" }).click();
}

const newEmail = () => `join-new-${crypto.randomUUID()}@example.test`;
const forget = async (email: string) => {
  await rows(`DELETE FROM users WHERE email = $1`, [email]);
  await rows(`DELETE FROM beta_access WHERE email = $1`, [email]);
};

test("signed out, it asks for an email and nothing else", async ({ page }) => {
  await page.goto("/join");
  await expect(page.getByRole("heading", { level: 1, name: "Join Jane" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me a link" })).toBeVisible();
  await expect(page.getByRole("main").locator('input:not([type="hidden"])')).toHaveCount(1);
  await expect(page.getByRole("main").getByText(/invite|private beta/i)).toHaveCount(0);
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  // /signup keeps asking for both.
  await page.goto("/signup");
  await expect(page.getByLabel("Invite code")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Terms/ })).toBeVisible();
});

test("a new person gets in with only an email, and comes back to the form", async ({ page }) => {
  const email = newEmail();
  // An address of its own: the sign-in limit is per IP, and reruns on one database would reach it.
  const part = () => Math.floor(Math.random() * 250);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `10.88.${part()}.${part()}` });
  try {
    await page.goto("/join");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a link" }).click();
    // Held before the email goes out (which has nowhere to go in this run).
    await expect
      .poll(async () => (await rows(`SELECT 1 FROM beta_access WHERE email = $1`, [email])).length)
      .toBe(1);
    await openLink(page, email);
    await expect(page).toHaveURL("/join");
    await expect(page.getByLabel("Mobile number (US)")).toBeVisible();
    expect(await rows(`SELECT terms_version FROM users WHERE email = $1`, [email])).toEqual([
      { terms_version: null },
    ]);
  } finally {
    await forget(email);
  }
});

test("an address that didn't start here still needs an invite", async ({ page }) => {
  const email = newEmail();
  try {
    await openLink(page, email);
    await expect(page).toHaveURL(/\/signup\?error=InviteRequired/);
    expect(await rows(`SELECT 1 FROM users WHERE email = $1`, [email])).toEqual([]);
  } finally {
    await forget(email);
  }
});

test("nothing goes without a number and both boxes, and consent is saved before the link", async ({
  page,
  baseURL,
}) => {
  const id = await signIn(page, baseURL);
  const atTokenRequest: unknown[] = [];
  await plaidWindow(page, "public-sandbox-stand-in");
  await page.route("**/api/plaid/link-token", async (route) => {
    atTokenRequest.push({ consents: (await consents(id)).length, terms: await terms(id) });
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
  const main = page.getByRole("main");
  await expect(main.getByText("By ticking both boxes you also agree to the")).toBeVisible();
  await expect(main.getByRole("link", { name: "Terms", exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
  // The bank routes refuse until the Terms are recorded.
  const early = await page.request.post("/api/plaid/link-token", { data: {} });
  expect(early.status()).toBe(403);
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
  await bank.click();
  await expect(phone).toBeFocused();
  await phone.fill(PHONE_TYPED);
  await texts.uncheck();
  await bank.click();
  await expect(texts).toBeFocused();
  await permission.uncheck();
  await texts.check();
  await bank.click();
  await expect(permission).toBeFocused();
  expect(atTokenRequest).toEqual([]);

  // The server asks the same of anyone who skips the page.
  const skipped = await page.request.post("/api/join/consent", {
    data: { phone: PHONE_TYPED, contact: true, texts: false },
  });
  expect(skipped.status()).toBe(400);
  expect(await consents(id)).toEqual([]);

  await permission.check();
  await bank.click();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible();
  expect(atTokenRequest).toEqual([{ consents: 2, terms: TERMS_VERSION }]);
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

const standInBank = (id: string) =>
  rows(
    `INSERT INTO plaid_items (id, user_id, plaid_item_id, access_token_encrypted, institution_name, updated_at)
     VALUES ($1, $2, $3, 'e2e', 'Stand-in bank', now())`,
    [`i${id}`, id, `e2e-item-${id}`],
  );

const everyConsent = (id: string) =>
  rows<{ phone: string | null; standing: boolean }>(
    `SELECT phone, revoked_at IS NULL AS standing FROM join_consents
     WHERE user_id = $1 AND kind = 'texts' ORDER BY granted_at`,
    [id],
  );

const emailOf = async (id: string) =>
  (await rows<{ email: string }>(`SELECT email FROM users WHERE id = $1`, [id]))[0]!.email;

async function finishWithLinkedBank(page: Page, id: string) {
  await standInBank(id);
  await page.goto("/join");
  await fillAndTick(page);
  await page.getByRole("button", { name: "Finish sign-up" }).click();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible();
}

test("a wrong number can be changed from the end screen, with both boxes ticked afresh", async ({
  page,
  baseURL,
}) => {
  const id = await signIn(page, baseURL);
  const plaidAsked: string[] = [];
  page.on("request", (r) => r.url().includes("/api/plaid/") && plaidAsked.push(r.url()));
  await finishWithLinkedBank(page, id);

  // Still there on the next visit, with the number and the way to change it.
  await page.reload();
  const main = page.getByRole("main");
  await expect(main.getByText(PHONE_TYPED)).toBeVisible();
  await expect(main.getByText(await emailOf(id))).toBeVisible();
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  const change = page.getByRole("button", { name: "Change number" });
  const phone = page.getByLabel("Mobile number (US)");
  const finish = page.getByRole("button", { name: "Finish sign-up" });
  const permission = page.getByRole("checkbox", { name: /permission to contact companies/ });
  const texts = page.getByRole("checkbox", { name: /agree to get text messages/ });
  await change.click();
  await expect(phone).toHaveValue(PHONE_TYPED);
  await expect(permission).not.toBeChecked();
  await expect(texts).not.toBeChecked();
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  // A number that isn't one: said beside the field, and nothing saved.
  await phone.fill("650-555");
  await permission.check();
  await texts.check();
  await expect(page.getByText("Enter a 10-digit US phone number.")).toBeVisible();
  await finish.click();
  await expect(phone).toBeFocused();
  const bad = await page.request.post("/api/join/consent", {
    data: { phone: "650-555", contact: true, texts: true },
  });
  expect(bad.status()).toBe(400);

  // A good number with a box unticked: nothing saved either.
  await phone.fill("(650) 555-0177");
  await texts.uncheck();
  await finish.click();
  await expect(texts).toBeFocused();
  const unticked = await page.request.post("/api/join/consent", {
    data: { phone: "(650) 555-0177", contact: true, texts: false },
  });
  expect(unticked.status()).toBe(400);
  expect(await everyConsent(id)).toEqual([{ phone: PHONE_STORED, standing: true }]);

  await texts.check();
  // Enter in the number field sends it too.
  await phone.press("Enter");
  await expect(main.getByText("(650) 555-0177")).toBeVisible();
  expect(await everyConsent(id)).toEqual([
    { phone: PHONE_STORED, standing: false },
    { phone: "+16505550177", standing: true },
  ]);
  expect(await consents(id)).toHaveLength(2);

  // In and out again without saving anything.
  await change.click();
  await phone.fill("(650) 555-0188");
  await page.getByRole("button", { name: "Keep the old number" }).click();
  await expect(main.getByText("(650) 555-0177")).toBeVisible();
  expect(await everyConsent(id)).toHaveLength(2);

  // Saved, and then the answer says it failed: the page shows what is stored, not what it had.
  await change.click();
  await phone.fill("(650) 555-0188");
  await permission.check();
  await texts.check();
  await page.route("**/api/join/consent", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.fulfill({ status: 500, json: {} });
  });
  await finish.click();
  await expect(main.getByText("(650) 555-0188")).toBeVisible();
  await expect(page.getByRole("heading", { name: "You're in" })).toBeVisible();
  expect((await everyConsent(id)).filter((c) => c.standing)).toEqual([
    { phone: "+16505550188", standing: true },
  ]);
  await page.unroute("**/api/join/consent");
  expect(plaidAsked).toEqual([]);

  const kept = await rows<{ row: string }>(
    `SELECT row_to_json(a)::text AS row FROM audit_log a WHERE actor_id = $1
     UNION ALL SELECT row_to_json(e)::text FROM analytics_events e WHERE user_id = $1
     UNION ALL SELECT row_to_json(v)::text FROM activity_events v WHERE user_id = $1`,
    [id],
  );
  expect(kept.map((k) => k.row).join()).not.toMatch(/555[^0-9]{0,2}01(23|77|88)/);
});

test("a wrong account can be left, from the form and from the end screen", async ({
  page,
  baseURL,
}) => {
  const first = await signIn(page, baseURL);
  await finishWithLinkedBank(page, first);
  const mine = await emailOf(first);
  // This person's own places only: other tests hold theirs alongside.
  const places = async () =>
    (await rows(`SELECT 1 FROM beta_access WHERE email = $1`, [mine])).length;

  const leave = page.getByRole("button", { name: "Use a different email" });
  const atEmail = async () => {
    await expect(page).toHaveURL(/\/join$/);
    await expect(page.getByRole("textbox", { name: "Email" })).toBeVisible();
    await expect(page.getByText("Signed in as")).toHaveCount(0);
    await expect(page.getByRole("main")).not.toContainText("555-0123");
  };

  const before = await places();
  // As a test running alongside would: someone else's place appears while this one leaves.
  const bystander = newEmail();
  await rows(`INSERT INTO invite_codes (id, code, max_uses) VALUES ($1, $1, 1)`, [bystander]);
  await rows(`INSERT INTO beta_access (id, email, invite_code_id) VALUES ($1, $1, $1)`, [
    bystander,
  ]);
  await leave.click();
  await atEmail();
  await page.reload();
  await atEmail();
  // Leaving ends the session and nothing else: no place is held for anyone.
  expect(await places()).toBe(before);
  await forget(bystander);
  await rows(`DELETE FROM invite_codes WHERE id = $1`, [bystander]);
  expect((await rows(`SELECT 1 FROM sessions WHERE user_id = $1`, [first])).length).toBe(0);

  // Someone else, part way: their form shows who they are and none of the first person's number.
  const second = await signIn(page, baseURL);
  try {
    await page.goto("/join");
    const main = page.getByRole("main");
    await expect(main.getByText(await emailOf(second))).toBeVisible();
    await expect(page.getByLabel("Mobile number (US)")).toHaveValue("");
    await expect(main).not.toContainText("555-0123");
    await noSidewaysScroll(page);
    await leave.click();
    await atEmail();
    expect(await consents(second)).toEqual([]);
  } finally {
    await deleteUser(second);
    userId = first;
  }
});

test("a mistyped email leads back to /join, with what was typed there to put right", async ({
  page,
}) => {
  const typo = newEmail().replace("example.test", "exmaple.test");
  const right = typo.replace("exmaple", "example");
  const part = () => Math.floor(Math.random() * 250);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `10.89.${part()}.${part()}` });
  const held = (email: string) => async () =>
    (await rows(`SELECT 1 FROM beta_access WHERE email = $1`, [email])).length;
  // Where Auth.js sends someone once a link is asked for. This run has nowhere to send email to.
  const checkEmail = "/login/check-email?provider=resend&type=email";
  const main = page.getByRole("main");
  // The address as the browser holds it: there once the action has answered, which is later than
  // the place it saves first.
  const kept = async () =>
    decodeURIComponent(
      (await page.context().cookies()).find((c) => c.name === "fc_join_sent")?.value ?? "",
    );
  try {
    await page.goto("/join");
    await page.getByLabel("Email").fill(typo);
    await page.getByRole("button", { name: "Email me a link" }).click();
    await expect.poll(kept).toBe(typo);
    expect(await held(typo)()).toBe(1);
    await page.goto(checkEmail);
    await expect(main.getByText(typo)).toBeVisible();
    await expect(main.getByRole("link", { name: "sign up with an invite" })).toHaveCount(0);
    await noSeriousViolations(page);
    await main.getByRole("link", { name: "Use a different email" }).click();
    await expect(page).toHaveURL("/join?again=1");
    await expect(page.getByLabel("Email")).toHaveValue(typo);
    expect(page.url()).not.toContain("exmaple");

    await page.getByLabel("Email").fill(right);
    await page.getByRole("button", { name: "Email me a link" }).click();
    await expect.poll(kept).toBe(right);
    expect(await held(right)()).toBe(1);
    await page.goto(checkEmail);
    await expect(main.getByText(right)).toBeVisible();

    // /login asks for its own link: its "check your email" is as it always was.
    await page.goto("/login");
    await page.getByLabel("Email").fill(right);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect.poll(kept).toBe("");
    await page.goto(checkEmail);
    await expect(main.getByText(right)).toHaveCount(0);
    await expect(main.getByRole("link", { name: "Use a different email" })).toHaveAttribute(
      "href",
      "/login",
    );
  } finally {
    await forget(typo);
    await forget(right);
  }
});

// The browser's own "Please fill out this field" bubble is replaced by the page's words. Every form
// with something to fill in carries noValidate, so no bubble can appear.
const formsWithFields = (page: Page) =>
  page
    .getByRole("main")
    .locator('form:has(input:not([type="hidden"]))')
    .evaluateAll((forms) => forms.map((f) => (f as HTMLFormElement).noValidate));

// The message the field points at: there, saying this, and drawn below the field.
async function saysUnder(page: Page, field: ReturnType<Page["getByLabel"]>, words: string) {
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(words);
  const message = page.getByRole("main").getByText(words, { exact: true });
  await expect(message).toBeVisible();
  expect((await message.boundingBox())!.y).toBeGreaterThanOrEqual(
    (await field.boundingBox())!.y + (await field.boundingBox())!.height,
  );
}

test("an empty or wrong email is answered under the field, in the page's own words", async ({
  page,
}) => {
  const posts: string[] = [];
  page.on("request", (r) => r.method() === "POST" && posts.push(r.url()));
  await page.goto("/join");
  const email = page.getByRole("textbox", { name: "Email" });
  const send = page.getByRole("button", { name: "Email me a link" });
  // The form streams in after the page.
  await expect(send).toBeEnabled();
  expect(await formsWithFields(page)).toEqual([true]);
  await expect(email).not.toHaveAttribute("aria-invalid", "true");

  await send.click();
  await saysUnder(page, email, "Type your email.");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Type your email.");
  await expect(email).toBeFocused();
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  await email.fill("sam at example");
  await email.press("Enter");
  await saysUnder(page, email, "Enter a valid email address.");
  await expect(page.getByText("Type your email.")).toHaveCount(0);

  // Put right: the message goes.
  await email.fill("sam@example.test");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(email).not.toHaveAttribute("aria-invalid", "true");
  expect(posts.filter((url) => url.includes("/join"))).toEqual([]);
  await expect(page).toHaveURL("/join");
});

test("an empty number and unticked boxes are each answered under their field", async ({
  page,
  baseURL,
}) => {
  const id = await signIn(page, baseURL);
  const posts: string[] = [];
  page.on("request", (r) => /api\/(join\/consent|plaid)/.test(r.url()) && posts.push(r.url()));
  await page.goto("/join");
  const bank = page.getByRole("button", { name: "Link your bank" });
  const phone = page.getByLabel("Mobile number (US)");
  const permission = page.getByRole("checkbox", { name: /permission to contact companies/ });
  const texts = page.getByRole("checkbox", { name: /agree to get text messages/ });
  await expect(phone).toBeEnabled();
  expect(await formsWithFields(page)).toEqual([true]);

  await bank.click();
  await saysUnder(page, phone, "Type your mobile number.");
  await saysUnder(page, texts, "Tick both boxes to continue.");
  await expect(permission).toHaveAttribute("aria-invalid", "true");
  await expect(permission).toHaveAccessibleDescription("Tick both boxes to continue.");
  await expect(phone).toBeFocused();
  await noSidewaysScroll(page);
  await noSeriousViolations(page);

  // Each message goes as its own field is put right.
  await phone.fill(PHONE_TYPED);
  await expect(page.getByText("Type your mobile number.")).toHaveCount(0);
  await expect(phone).not.toHaveAttribute("aria-invalid", "true");
  await expect(phone).toHaveAccessibleDescription("Where Jane texts you.");
  // Enter sends it, and the first thing still missing is where the cursor goes.
  await phone.press("Enter");
  await expect(permission).toBeFocused();
  await permission.check();
  await expect(permission).not.toHaveAttribute("aria-invalid", "true");
  await bank.click();
  await expect(texts).toBeFocused();
  await expect(texts).toHaveAttribute("aria-invalid", "true");
  await texts.check();
  await expect(page.getByText("Tick both boxes to continue.")).toHaveCount(0);
  await expect(texts).not.toHaveAttribute("aria-invalid", "true");
  expect(posts).toEqual([]);
  expect(await consents(id)).toEqual([]);
});

test("changing the number with the form empty is answered under the fields too", async ({
  page,
  baseURL,
}) => {
  const id = await signIn(page, baseURL);
  await finishWithLinkedBank(page, id);
  await page.getByRole("button", { name: "Change number" }).click();
  const phone = page.getByLabel("Mobile number (US)");
  const texts = page.getByRole("checkbox", { name: /agree to get text messages/ });
  await expect(phone).toBeEnabled();
  expect(await formsWithFields(page)).toEqual([true]);

  await phone.fill("");
  await phone.press("Enter");
  await saysUnder(page, phone, "Type your mobile number.");
  await saysUnder(page, texts, "Tick both boxes to continue.");
  await expect(phone).toBeFocused();
  expect(await everyConsent(id)).toEqual([{ phone: PHONE_STORED, standing: true }]);

  // Back out and in again: nothing is held against a fresh form.
  await page.getByRole("button", { name: "Keep the old number" }).click();
  await page.getByRole("button", { name: "Change number" }).click();
  await expect(page.getByText("Tick both boxes to continue.")).toHaveCount(0);
  await expect(phone).not.toHaveAttribute("aria-invalid", "true");
});

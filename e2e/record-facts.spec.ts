import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// What Jane knows, for the names and emails Jane keeps to fill things in (src/lib/record/): the
// section lists each fact with where it came from, Forget removes one for good, "my name" and "my
// email for letters" are typed in there, a failure is said in a plain sentence, and Delete all memory
// clears the table. Run on the desktop and on the phone project; the phone width (375 px) has its
// own check for no sideways scroll.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(120_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
  userId = undefined;
});

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

// An uploaded account (so the person is real, not a sample), and two facts Jane keeps to fill in.
async function seed(id: string) {
  await withClient(async (client) => {
    await client.query(
      `INSERT INTO accounts (id, user_id, source, name, type, subtype, current_balance_cents, updated_at)
       VALUES ($1, $2, 'csv', 'Checking', 'depository', 'checking', 250000, now())`,
      [`acc${crypto.randomUUID().replaceAll("-", "")}`, id],
    );
    const fact = (
      subjectKind: string,
      subjectKey: string,
      area: string,
      key: string,
      value: string,
      origin: string,
    ) =>
      client.query(
        `INSERT INTO record_facts (id, user_id, area, subject_kind, subject_key, key, value, origin, as_of, confidence)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '2026-10-03', $9)`,
        [
          `rf${crypto.randomUUID().replaceAll("-", "")}`,
          id,
          area,
          subjectKind,
          subjectKey,
          key,
          JSON.stringify({ v: value }),
          origin,
          origin === "told" ? 100 : 80,
        ],
      );
    await fact(
      "merchant",
      "streamflix",
      "merchant",
      "merchant.account_email",
      "priya@example.com",
      "told",
    );
    await fact(
      "merchant",
      "streamflix",
      "merchant",
      "merchant.account_holder_name",
      "Priya Raman",
      "account",
    );
  });
}

const rowCount = (id: string) =>
  withClient(
    async (client) =>
      (await client.query("SELECT count(*)::int AS n FROM record_facts WHERE user_id = $1", [id]))
        .rows[0].n as number,
  );

async function openPage(
  page: Page,
  id: string,
  context: Parameters<typeof signInWith>[0],
  token: string,
  baseURL: string | undefined,
) {
  await signInWith(context, token, baseURL);
  await page.goto("/settings/memory");
  await expect(
    page.getByRole("heading", { level: 2, name: "Names and emails Jane keeps" }),
  ).toBeVisible({
    timeout: 60_000,
  });
  return id;
}

test("lists each fact with where it came from, and Forget removes one for good", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await seed(userId);
  await openPage(page, userId, context, user.sessionToken, baseURL);

  const list = page.getByRole("list", { name: "What Jane keeps about companies and banks" });
  const email = list.getByRole("listitem").filter({ hasText: "Email on the account" });
  await expect(email).toContainText("Streamflix");
  await expect(email).toContainText("priya@example.com");
  await expect(email).toContainText("Your answer, Oct 3");
  const holder = list.getByRole("listitem").filter({ hasText: "Name on the account" });
  await expect(holder).toContainText("From your account name, Oct 3: check it");

  // A tap before the page has hydrated can be lost, so tap again only while the button is there.
  const forget = email.getByRole("button", { name: /^Forget/ });
  await expect(async () => {
    if ((await forget.count()) > 0) await forget.click({ timeout: 5_000 });
    await expect(
      list.getByRole("listitem").filter({ hasText: "Email on the account" }),
    ).toHaveCount(0, {
      timeout: 15_000,
    });
  }).toPass({ timeout: 60_000 });
  await page.reload();
  await expect(list.getByRole("listitem").filter({ hasText: "Email on the account" })).toHaveCount(
    0,
  );
  await expect(list.getByRole("listitem").filter({ hasText: "Name on the account" })).toHaveCount(
    1,
  );
  expect(await rowCount(userId)).toBe(1);
});

test("my name and my email for letters are typed in, saved, and kept after a reload", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await seed(userId);
  await openPage(page, userId, context, user.sessionToken, baseURL);

  const name = page.getByLabel("My name");
  await expect(async () => {
    await name.fill("Priya Raman");
    await page.getByRole("button", { name: /^Save\s*: My name/ }).click({ timeout: 5_000 });
    await expect(page.getByRole("status").filter({ hasText: "Saved." }).first()).toBeVisible({
      timeout: 15_000,
    });
  }).toPass({ timeout: 60_000 });
  // A name with digits is not taken, and the sentence says why.
  await name.fill("Priya 4111 1111 1111 1111");
  await page.getByRole("button", { name: /^Save\s*: My name/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Leave out long numbers" })).toBeVisible();
  // The refused text stays in the box, so the person can see what to fix (React empties an
  // uncontrolled field when an action finishes).
  await expect(name).toHaveValue("Priya 4111 1111 1111 1111");
  await name.fill("Priya Raman");
  await page.getByLabel("My email").fill("priya@localhost");
  await page.getByRole("button", { name: /^Save\s*: My email/ }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Enter one email address" }),
  ).toBeVisible();
  await expect(page.getByLabel("My email")).toHaveValue("priya@localhost");

  await page.getByLabel("My email").fill("priya@example.com");
  await page.getByRole("button", { name: /^Save\s*: My email/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." }).first()).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("My name")).toHaveValue("Priya Raman");
  await expect(page.getByLabel("My email")).toHaveValue("priya@example.com");
  const stored = await withClient(
    async (client) =>
      (
        await client.query(
          "SELECT key, origin FROM record_facts WHERE user_id = $1 AND subject_kind = 'self' ORDER BY key",
          [userId],
        )
      ).rows,
  );
  expect(stored).toEqual([
    { key: "contact.email", origin: "told" },
    { key: "contact.full_name", origin: "told" },
  ]);
});

test("a forget that fails says so in a plain sentence, and nothing says it worked", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await seed(userId);
  await withClient((client) =>
    client.query(`
      CREATE OR REPLACE FUNCTION e2e_record_no_delete() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'e2e: delete refused'; END $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS e2e_record_no_delete ON record_facts;
      CREATE TRIGGER e2e_record_no_delete BEFORE DELETE ON record_facts
        FOR EACH ROW WHEN (OLD.user_id = '${userId}') EXECUTE FUNCTION e2e_record_no_delete();`),
  );
  try {
    await openPage(page, userId, context, user.sessionToken, baseURL);
    const email = page
      .getByRole("list", { name: "What Jane keeps about companies and banks" })
      .getByRole("listitem")
      .filter({ hasText: "Email on the account" });
    await expect(async () => {
      await email.getByRole("button", { name: /^Forget/ }).click({ timeout: 5_000 });
      await expect(email.getByRole("alert")).toHaveText("That wasn't forgotten. Try again.", {
        timeout: 15_000,
      });
    }).toPass({ timeout: 60_000 });
    // Still listed, still stored.
    await expect(email).toContainText("priya@example.com");
    expect(await rowCount(userId)).toBe(2);

    // Delete all memory fails at the record: the page says what is still there.
    await page.getByRole("checkbox", { name: /I understand/ }).check();
    await page.getByRole("button", { name: "Delete all memory" }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Not everything was deleted." }),
    ).toContainText("2 names and emails Jane keeps");
    expect(await rowCount(userId)).toBe(2);
  } finally {
    await withClient((client) =>
      client.query("DROP TRIGGER IF EXISTS e2e_record_no_delete ON record_facts"),
    );
  }
});

test("Delete all memory clears the record on the page and in the table", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await seed(userId);
  await openPage(page, userId, context, user.sessionToken, baseURL);
  await expect(
    page.getByRole("list", { name: "What Jane keeps about companies and banks" }),
  ).toBeVisible();

  const box = page.getByRole("checkbox", { name: /I understand/ });
  await expect(async () => {
    await box.check();
    await page.getByRole("button", { name: "Delete all memory" }).click({ timeout: 5_000 });
    expect(await rowCount(userId!)).toBe(0);
  }).toPass({ timeout: 60_000 });
  await page.reload();
  await expect(page.getByText("Nothing about a company or a bank is kept yet.")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "What Jane keeps about companies and banks" }),
  ).toHaveCount(0);
});

test("at 375 px the section has no sideways scroll and every control is at least 44 px", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await signedInUser("user");
  userId = user.userId;
  await seed(userId);
  await page.setViewportSize({ width: 375, height: 812 });
  await openPage(page, userId, context, user.sessionToken, baseURL);
  const section = page.locator("[data-record-section]");
  await expect(section).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const small = await section.locator("button, input:not([type=hidden])").evaluateAll((els) =>
    els
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { name: el.getAttribute("name") ?? el.textContent, h: Math.round(r.height) };
      })
      .filter((e) => e.h < 44),
  );
  expect(small).toEqual([]);
});

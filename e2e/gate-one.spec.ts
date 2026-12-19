import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { GATE_ONE } from "../src/config/gate-one";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// Gate 1 on /admin/metrics (spec step 299). Until the founders set the start day and the gate day
// in src/config/gate-one.ts the block says so and shows no numbers; once they do, each of the six
// numbers has its row. Either way an admin adds a #6 entry: a wrong one is refused with the reason,
// a right one is saved with its audit row. Other test runs share the database, so it checks the
// shape, not the counts. A non-admin's 404 on /admin/metrics is in e2e/admin.spec.ts.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");

async function query<T>(sql: string, values: unknown[]): Promise<T[]> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows as T[];
  } finally {
    await client.end();
  }
}

test.describe("Gate 1 on /admin/metrics", () => {
  let userId: string | undefined;

  test.afterEach(async () => {
    if (!userId) return;
    // The entries this admin saved, found through their audit rows, which don't go with the person.
    await query(
      `DELETE FROM gate_one_ai_answers WHERE id IN (
        SELECT target_id FROM audit_log WHERE actor_id = $1 AND event = 'gate_one_ai_answers_saved')`,
      [userId],
    );
    await query(
      `DELETE FROM audit_log WHERE actor_id = $1 AND event = 'gate_one_ai_answers_saved'`,
      [userId],
    );
    await deleteUser(userId);
  });

  test("an admin sees the block and adds a #6 entry", async ({ context, page, baseURL }) => {
    // The dev server compiles the page and its two server-action round trips on first use.
    test.setTimeout(120_000);
    const user = await signedInUser("admin");
    userId = user.userId;
    await signInWith(context, user.sessionToken, baseURL);
    const response = await page.goto("/admin/metrics");
    expect(response?.status()).toBe(200);

    const block = page.locator("[data-gate-one]");
    await expect(block.getByRole("heading", { name: "Gate 1", level: 2 })).toBeVisible();
    if (GATE_ONE.startDay === null || GATE_ONE.gateDay === null) {
      await expect(block.locator("[data-gate-one-days]")).toContainText("src/config/gate-one.ts");
      await expect(block.getByRole("table")).toHaveCount(0);
    } else {
      for (const name of [
        "#1 Linked users",
        "#2 Approved a move",
        `#3 Active in days ${GATE_ONE.activeFromDay}–${GATE_ONE.activeToDay}`,
        "#4 Jane Cash waitlist",
        "#5 Founding members",
        "#6 Their own AI",
      ]) {
        await expect(block.getByRole("rowheader", { name, exact: true })).toBeVisible();
      }
      await expect(block.locator("[data-gate-one-answer]")).toContainText(
        /^(As of today|The verdict on)/,
      );
    }
    // The Closed beta block is still there, after Gate 1.
    await expect(page.getByRole("heading", { name: "Closed beta", level: 2 })).toBeVisible();

    const form = block.locator("[data-own-ai-form]");
    await form.getByLabel("People asked").fill("3");
    await form.getByLabel("Said yes").fill("5");
    await form.getByLabel("Date asked").fill("2026-01-02");
    await form.getByRole("button", { name: "Save entry" }).click();
    await expect(form.getByRole("alert")).toHaveText("Said yes can't be more than people asked.");
    // The refused entry stays as typed, to correct.
    await expect(form.getByLabel("People asked")).toHaveValue("3");
    await expect(form.getByLabel("Date asked")).toHaveValue("2026-01-02");

    await form.getByLabel("Said yes").fill("1");
    await form.getByRole("button", { name: "Save entry" }).click();
    await expect(form.getByRole("status")).toHaveText("Saved. The latest entry counts for #6.");
    await expect(form.getByLabel("People asked")).toHaveValue("");
    // Two numbers and a day, with the admin's audit row; nothing about who was asked.
    const audits = await query<{ metadata: unknown }>(
      `SELECT metadata FROM audit_log WHERE actor_id = $1 AND event = 'gate_one_ai_answers_saved'`,
      [userId],
    );
    expect(audits.map((a) => a.metadata)).toEqual([
      { asked: 3, said_yes: 1, asked_on: "2026-01-02" },
    ]);
  });
});

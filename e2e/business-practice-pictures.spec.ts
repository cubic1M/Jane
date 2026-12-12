import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { ownerStamp } from "../src/lib/practice/ids";
import { seedBills } from "./bills-seed";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// Pictures of the practice case, for a person to look at before it ships: not a test of anything. Runs
// only when PRACTICE_PICTURES_DIR names a folder, on a <name>.localhost address, on a computer and a
// phone, in the light and the dark:
//   PRACTICE_PICTURES_DIR=/some/folder npx playwright test --project=chromium e2e/business-practice-pictures.spec.ts

const DIR = process.env.PRACTICE_PICTURES_DIR;
test.skip(!E2E_DATABASE_URL || !DIR, "needs E2E_DATABASE_URL and PRACTICE_PICTURES_DIR");

const PORT = Number(process.env.E2E_PORT ?? 3000);
const HOST = `http://practice.localhost:${PORT}`;
const SIZES = {
  desktop: { width: 1280, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

async function start(page: Page, bill: string, desk: string, target: number, accept: number) {
  await page.goto(`${HOST}/business/practice/new?bill=${bill}`);
  const says = await page.getByText(/The bill says \$[\d,.]+ a month now/).innerText();
  const now = Number(/\$([\d,.]+)/.exec(says)![1]!.replaceAll(",", ""));
  await page.getByLabel("The price you'd like, a month").fill((now * target).toFixed(2));
  await page
    .getByLabel("The most Jane may agree to without asking you, a month")
    .fill((now * accept).toFixed(2));
  await page.getByRole("radio", { name: new RegExp(desk) }).check();
  await page.getByRole("button", { name: "Start the practice" }).click();
  await expect(page).toHaveURL(/\/business\/practice\/trial_practice_/);
  return new URL(page.url()).pathname;
}

test("pictures of the practice case", async ({ context, page }) => {
  test.setTimeout(300_000);
  const user = await signedInUser("admin");
  try {
    await signInWith(context, user.sessionToken, HOST);
    const [bill, plain] = await seedBills(user.userId, [
      { fixture: "monthly-november" },
      { fixture: "blocks-three-col", vendorName: "AT&T Mobility LLC" },
    ]);
    const form = `/business/practice/new?bill=${bill}`;
    // Harbor gives back the old price, which is above the accept line: the offer is the owner's to answer.
    const midway = await start(page, bill!, "Harbor Cable", 0.7, 0.8);
    await page.getByRole("button", { name: "Play to the end" }).click();
    // A vendor that keeps saying no: the bill's own evidence, then a call, as text, then the owner.
    const call = await start(page, plain!, "Summit Telecom", 0.7, 0.9);
    await page.getByRole("button", { name: "Play to the end" }).click();
    // Finished, and proven.
    const finished = await start(page, bill!, "Harbor Cable", 0.7, 0.95);
    await page.getByRole("button", { name: "Play to the end" }).click();
    // Agreed, and not applied.
    const notApplied = await start(page, bill!, "Pioneer Fiber", 0.7, 0.95);
    await page.getByRole("button", { name: "Play to the end" }).click();

    const pages: Record<string, string> = {
      "1-start-form": form,
      "2-midway-offer-waiting": midway,
      "3-text-call": call,
      "4-finished-proven": finished,
      "5-not-applied": notApplied,
    };
    mkdirSync(DIR!, { recursive: true });
    for (const [sizeName, size] of Object.entries(SIZES)) {
      for (const scheme of ["light", "dark"] as const) {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: scheme });
        for (const [name, path] of Object.entries(pages)) {
          await page.goto(`${HOST}${path}`);
          await page.locator("main").waitFor();
          // Messages open once, so the picture shows what was said.
          for (const summary of await page.locator("summary").all()) await summary.click();
          await page.screenshot({
            path: join(DIR!, `${name}-${sizeName}-${scheme}.png`),
            fullPage: true,
          });
        }
        // The team's page, open on the offer decision.
        await page.goto(`${HOST}${midway}`);
        const admin = await page.getByRole("link", { name: /team's page/ }).getAttribute("href");
        await page.goto(`${HOST}${admin}`);
        await page.waitForLoadState("networkidle");
        await page.locator("main").waitFor();
        const offer = page.getByText("What should Jane do about the vendor's reply?").first();
        for (let i = 0; i < 12 && !(await offer.isVisible()); i++) {
          const next = page.getByRole("button", { name: /^Next/ }).first();
          if (!(await next.isVisible())) break;
          await next.click();
        }
        await page.screenshot({
          path: join(DIR!, `6-team-offer-decision-${sizeName}-${scheme}.png`),
          fullPage: true,
        });
      }
    }
  } finally {
    const client = new Client({ connectionString: E2E_DATABASE_URL });
    await client.connect();
    const gone = await client.query("SELECT id FROM users WHERE id LIKE $1", [
      `${ownerStamp(user.userId)}%`,
    ]);
    for (const row of gone.rows) {
      await client.query("DELETE FROM jobs WHERE payload->>'userId' = $1", [row.id]);
      await client.query("DELETE FROM users WHERE id = $1", [row.id]);
    }
    await client.end();
    await deleteUser(user.userId);
  }
});

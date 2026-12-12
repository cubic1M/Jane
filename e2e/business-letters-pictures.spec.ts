import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "@playwright/test";
import { seedBills } from "./bills-seed";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { LETTER_ACCOUNT, makeLetterable } from "./letters-seed";
import { signInWith } from "./session";

// Pictures of the permission letter's screens, for a person to look at: not a test of anything. Runs only
// when LETTER_PICTURES_DIR names a folder: LETTER_PICTURES_DIR=/some/folder npx playwright test
// --project=chromium e2e/business-letters-pictures.spec.ts

const DIR = process.env.LETTER_PICTURES_DIR;
test.skip(!E2E_DATABASE_URL || !DIR, "needs E2E_DATABASE_URL and LETTER_PICTURES_DIR");

const SIZES = {
  desktop: { width: 1280, height: 900, scheme: "light" },
  phone: { width: 390, height: 844, scheme: "dark" },
} as const;

test("pictures of every screen of the permission letter", async ({ context, page, baseURL }) => {
  test.setTimeout(240_000);
  const user = await signedInUser("user");
  try {
    await signInWith(context, user.sessionToken, baseURL);
    mkdirSync(DIR!, { recursive: true });
    for (const [sizeName, size] of Object.entries(SIZES)) {
      const [bill] = await seedBills(user.userId, [{ fixture: "monthly-november" }]);
      await makeLetterable(bill);
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.emulateMedia({ colorScheme: size.scheme });
      const shot = (name: string) =>
        page.screenshot({
          path: join(DIR!, `${name}-${sizeName}-${size.scheme}.png`),
          fullPage: true,
        });

      await page.goto("/business/letters");
      await page.locator("main").waitFor();
      if (sizeName === "desktop") await shot("0-list-empty");
      await page.goto(`/business/letters/new?bill=${bill}`);
      await page.getByLabel("Business address").fill("12 Elm St, Springfield, CA 94000");
      await page.getByLabel("The full account number", { exact: false }).fill(LETTER_ACCOUNT);
      await page.getByLabel("Your full name").fill("Pat Owner");
      await page.getByLabel("Your title").fill("Owner");
      await page.getByLabel("Your phone").fill("415-555-0100");
      await shot("1-form");
      await page.getByRole("button", { name: "Read the letter" }).click();
      await page.getByRole("region", { name: "The letter" }).waitFor();
      await page.getByLabel("I am authorised to sign for this business.").check();
      await page.getByLabel("I agree to sign electronically.").check();
      await page.getByLabel("Type your full name again to sign").fill("Pat Owner");
      await shot("2-letter-before-signing");
      await page.getByRole("button", { name: "Sign the letter" }).click();
      await page.getByRole("article", { name: "The signed letter" }).waitFor();
      await shot("3-signed");
      await page.goto("/business/letters");
      await shot("5-list");
      await page.getByRole("link", { name: /account ending 0931/ }).click();
      await page.getByRole("button", { name: "End this permission" }).click();
      await page.getByRole("button", { name: "Yes, end it" }).click();
      await page.getByText(/^Ended /).waitFor();
      await shot("4-ended");
      await page.goto("/business/letters");
      await shot("5-list-ended");
    }
  } finally {
    await deleteUser(user.userId);
  }
});

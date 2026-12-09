import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "@playwright/test";
import { seedBills } from "./bills-seed";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { signInWith } from "./session";

// Pictures of the bill check, for a person to look at before it ships: not a test of anything. Runs only
// when BILL_PICTURES_DIR names a folder, and writes a screenshot of each page, on a computer and a phone,
// in the light and the dark: BILL_PICTURES_DIR=/some/folder npx playwright test --project=chromium
// e2e/business-bills-pictures.spec.ts

const DIR = process.env.BILL_PICTURES_DIR;
test.skip(!E2E_DATABASE_URL || !DIR, "needs E2E_DATABASE_URL and BILL_PICTURES_DIR");

const SIZES = {
  desktop: { width: 1280, height: 900 },
  phone: { width: 390, height: 844 },
} as const;

test("pictures of every page of the bill check", async ({ context, page, baseURL }) => {
  test.setTimeout(240_000);
  const user = await signedInUser("user");
  try {
    await signInWith(context, user.sessionToken, baseURL);
    const [october, november, clean, review, reading] = await seedBills(user.userId, [
      {
        fixture: "blocks-three-col",
        vendorName: "AT&T Mobility LLC",
        billDate: "2026-10-17",
        asPicture: true,
        quoteChanges: [["Nov 18 - Dec 17", "Oct 18 - Nov 17"]],
        change: (a) => {
          const line = a.lines.find((l) => l.description === "Internet 50 Promotional Offer")!;
          line.amount = "54.99";
          const header = a.header as { newCharges: string };
          header.newCharges = (parseFloat(header.newCharges) - 10).toFixed(2);
        },
      },
      { fixture: "blocks-three-col", vendorName: "AT&T Mobility LLC" },
      {
        fixture: "cable-three-page",
        billDate: "2026-11-14",
        change: (a) => void (a.header.accountNumber = "7700 1200 5566"),
      },
      { fixture: "carrier-invoice", change: (a) => void a.lines.pop() },
      "reading",
    ]);
    void october;
    const pages = {
      "1-upload": "/business",
      "2-report-findings": `/business/bills/${november}`,
      "3-report-nothing-wrong": `/business/bills/${clean}`,
      "4-report-could-not-check": `/business/bills/${review}`,
      "5-reading": `/business/bills/${reading}`,
    };
    mkdirSync(DIR!, { recursive: true });
    for (const [sizeName, size] of Object.entries(SIZES)) {
      for (const scheme of ["light", "dark"] as const) {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: scheme });
        for (const [name, path] of Object.entries(pages)) {
          await page.goto(path);
          await page.locator("main").waitFor();
          // The findings and the nothing-wrong report open their details once, so the picture shows them.
          if (name === "2-report-findings") {
            for (const summary of await page.getByText("Show on the bill").all())
              await summary.click();
          }
          if (name === "3-report-nothing-wrong") {
            await page.getByText("What Jane checked").click();
            await page.getByText("What Jane could not check").click();
          }
          await page.screenshot({
            path: join(DIR!, `${name}-${sizeName}-${scheme}.png`),
            fullPage: true,
          });
        }
      }
    }
  } finally {
    await deleteUser(user.userId);
  }
});

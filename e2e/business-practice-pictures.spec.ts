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

// A bill made up for the ladder: an ended promotion ($10 a month) and a paper bill fee, so a vendor
// can be asked about both. Written the way the bill check writes a read one.
async function seedLadderBill(userId: string): Promise<string> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const s = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
    const [business, bill] = [`bz${s}`, `bill${s}`];
    await client.query(
      `INSERT INTO businesses (id, user_id, name, updated_at) VALUES ($1, $2, 'Springfield Dental', now())`,
      [business, userId],
    );
    await client.query(
      `INSERT INTO business_bills (id, user_id, business_id, status, check_level, vendor_name_on_bill, account_last4,
         bill_date, period_start, period_end, due_date, file_name, content_type, size_bytes, file_sha256, reader_model,
         read_at, updated_at)
       VALUES ($1,$2,$3,'read','text_checked','Practice Vendor','4821','2026-12-18','2026-11-18','2026-12-17',
         '2027-01-08','bill.pdf','application/pdf',1000,$4,'e2e-stub', now(), now())`,
      [bill, userId, business, `sha-${bill}`],
    );
    const lines: [number, string, number, string, string][] = [
      [1, "Business Internet 500", 8000, "recurring", "Monthly charges"],
      [2, "Voice line", 1500, "recurring", "Monthly charges"],
      [3, "Paper bill fee", 299, "company_fee", "Fees"],
      [4, "State tax", 900, "tax", "Taxes"],
    ];
    for (const [position, description, amount, cls, heading] of lines) {
      await client.query(
        `INSERT INTO business_bill_lines (id, user_id, bill_id, position, page, section_heading, description, quote,
           amount_cents, is_subtotal, period_start, period_end, charge_class, class_source)
         VALUES ($1,$2,$3,$4,1,$5,$6,$6,$7,false,'2026-11-18','2026-12-17',$8,'heading')`,
        [`${bill}:l${position}`, userId, bill, position, heading, description, amount, cls],
      );
    }
    await client.query(
      `INSERT INTO business_bill_services (id, user_id, bill_id, position, page, quote, kind, name, service_address)
       VALUES ($1,$2,$3,1,1,'Business Internet 500','internet','Business Internet 500','12 Main Street, Springfield')`,
      [`${bill}:s1`, userId, bill],
    );
    await client.query(
      `INSERT INTO business_bill_findings (id, user_id, bill_id, code, kind, amount_cents, per, confidence_pct,
         line_ids, note_ids, facts, rule_version)
       VALUES ($1,$2,$3,'promo_expired','cost_ahead',1000,'month',90,'{}','{}','{}',1)`,
      [`${bill}:f1`, userId, bill],
    );
    return bill;
  } finally {
    await client.end();
  }
}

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
    // The whole Summit ladder, to its end: no, the evidence, $20 off with a 24-month contract, the push
    // for no contract, $10 off, and the owner has it when the vendor won't move.
    const ladderBill = await seedLadderBill(user.userId);
    const ladder = await start(page, ladderBill, "Summit Telecom", 0.7, 0.8);
    await page.getByRole("button", { name: "Play to the end" }).click();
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
      "7-summit-ladder": ladder,
    };
    mkdirSync(DIR!, { recursive: true });
    for (const [sizeName, size] of Object.entries(SIZES)) {
      for (const scheme of ["light", "dark"] as const) {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: scheme });
        for (const [name, path] of Object.entries(pages)) {
          // The ladder is long: only the two pictures asked for.
          if (
            name === "7-summit-ladder" &&
            `${sizeName}-${scheme}` !== "desktop-light" &&
            `${sizeName}-${scheme}` !== "phone-dark"
          )
            continue;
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

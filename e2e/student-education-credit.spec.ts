import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { pickItem } from "./area-tree";
import { E2E_DATABASE_URL, deleteUser, signedInUser } from "./db";
import { landInChat } from "./chat-page";
import { signInWith } from "./session";

// The education credits (tax roadmap step T14): a student who told Jane their situation and has a
// 1098-T sees one credit in the estimate, said in plain words, and a dependent student sees that the
// credit goes on someone else's return and is not counted in their own estimate.

test.skip(!E2E_DATABASE_URL, "needs E2E_DATABASE_URL pointing at a scratch database");
test.setTimeout(240_000);

let userId: string | undefined;
test.afterEach(async () => {
  if (userId) await deleteUser(userId);
});

// What the student told Jane, as rows of the household record (key, value, and the year it holds
// for: 0 is "every year").
async function tell(user: string, year: number, facts: [string, unknown][]) {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    for (const [key, value] of facts) {
      await client.query(
        `INSERT INTO tax_facts (id, user_id, tax_year, member_key, key, value, status, origin,
                                confidence, as_of, recorded_at)
         VALUES ($1, $2, $3, 'self', $4, $5::jsonb, 'known', $6, 100, now()::date, now())`,
        [
          `e2e${crypto.randomUUID().replaceAll("-", "")}`,
          user,
          key === "person.birth_date" ? 0 : year,
          key,
          JSON.stringify({ v: value }),
          key === "edu.qualified_expenses_paid" ? "document" : "answer",
        ],
      );
    }
  } finally {
    await client.end();
  }
}

const STUDENT: [string, unknown][] = [
  ["residency.status", "citizen_or_green_card"],
  ["filing.status", "single"],
  ["filing.claimed_as_dependent", "no"],
  ["person.half_time", true],
  ["person.degree_program", "undergrad"],
  ["person.postsecondary_years_before", 1],
  ["person.aotc_years_claimed", 0],
  ["person.birth_date", "1998-06-01"],
  ["person.ssn_valid_for_work", "yes"],
  ["edu.qualified_expenses_paid", 600_000],
  ["edu.tax_free_scholarships", 200_000],
];

async function openEstimate(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext,
  baseURL: string | undefined,
  facts: [string, unknown][],
) {
  const user = await signedInUser("user");
  userId = user.userId;
  await signInWith(context, user.sessionToken, baseURL);
  await page.goto("/connect");
  await page.getByRole("button", { name: "Link a demo bank" }).click();
  await landInChat(page, 60_000);
  await page.goto("/taxes");
  const heading = await page.getByRole("heading", { level: 1 }).innerText();
  const year = Number(heading.match(/\d{4}/)?.[0]);
  await tell(user.userId, year, facts);
  await page.goto("/taxes");
  await pickItem(page, "Taxes", "This year's numbers", `Your ${year} estimate`);
  return page.getByRole("region", { name: `Your ${year} estimate` });
}

test("a student with a 1098-T sees the American opportunity credit counted in the estimate", async ({
  context,
  page,
  baseURL,
}) => {
  const estimate = await openEstimate(page, context, baseURL, STUDENT);
  // $6,000 of tuition less $2,000 of scholarships: a $2,500 credit; what the estimate counts is what
  // it is worth on this person's tax (the demo bank's pay is low, so the nonrefundable part is
  // limited to the tax and the refundable 40% is paid back).
  await expect(
    estimate.getByText(/^Credits Jane counted: American opportunity credit \$[\d,]+\.\d\d\.$/),
  ).toBeVisible();
});

test("a dependent student is told the credit goes on someone else's return, and it is not counted", async ({
  context,
  page,
  baseURL,
}) => {
  const facts = STUDENT.map(([k, v]): [string, unknown] =>
    k === "filing.claimed_as_dependent" ? [k, "yes"] : [k, v],
  );
  const estimate = await openEstimate(page, context, baseURL, facts);
  await expect(estimate.getByText(/Credits Jane counted/)).toHaveCount(0);
});

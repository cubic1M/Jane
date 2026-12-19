import { Client } from "pg";
import {
  ASSUMED_CURRENT_RATE_BPS,
  IDLE_CASH_MONTHS_OF_SPENDING,
  REFERENCE_HIGH_YIELD_RATE_BPS,
} from "../src/config/detection";
import { TERMS_VERSION } from "../src/config/legal";
import { formatCents } from "../src/lib/money";

// Signed-in end-to-end tests write to a database, so they only run when
// E2E_DATABASE_URL points at a scratch one. Never the live database.
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL;

// The dev server's AUTH_SECRET in signed-in tests, so tests can sign unsubscribe links.
export const E2E_AUTH_SECRET = process.env.AUTH_SECRET ?? "e2e-only-auth-secret-not-for-production";

if (E2E_DATABASE_URL && /neon\.tech/.test(E2E_DATABASE_URL)) {
  throw new Error("E2E_DATABASE_URL looks like a hosted database; use a scratch one.");
}

// Creates a user with a database session and returns the session cookie value. Admins
// by default, so CSV import is open to them.
export async function signedInUser(
  role: "admin" | "user" = "admin",
  {
    mfa = true,
    termsVersion = TERMS_VERSION,
  }: { mfa?: boolean; termsVersion?: string | null } = {},
): Promise<{ userId: string; sessionToken: string }> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const userId = `e2e${id}`;
  const sessionToken = `e2e-session-${id}`;
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      // In UTC, the runner's clock: with no timezone Jane uses US Pacific, so for the first
      // hours of each month (00:00-07:00Z) "this month" was October to Jane and November to the
      // specs, and six specs failed on every PR (debugger 11-01).
      `INSERT INTO users (id, email, role, terms_version, terms_accepted_at, updated_at, timezone)
       VALUES ($1, $2, $3, $4, now(), now(), 'UTC')`,
      [userId, `${userId}@example.test`, role, termsVersion],
    );
    await client.query(
      // Admins get a session that has already passed two-factor; e2e/mfa.spec.ts covers
      // the check itself.
      `INSERT INTO sessions (id, session_token, user_id, expires, mfa_verified_at)
       VALUES ($1, $2, $3, now() + interval '1 day', CASE WHEN $4 THEN now() END)`,
      [`s${id}`, sessionToken, userId, role === "admin" && mfa],
    );
  } finally {
    await client.end();
  }
  return { userId, sessionToken };
}

export async function deleteUser(userId: string): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

export async function digestEnabled(userId: string): Promise<boolean> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT digest_enabled FROM users WHERE id = $1`, [userId]);
    return rows[0]?.digest_enabled;
  } finally {
    await client.end();
  }
}

// How much Jane does on its own (the autopilot level), or null before it's chosen.
export async function autopilotLevel(userId: string): Promise<string | null> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT autopilot FROM users WHERE id = $1`, [userId]);
    return rows[0]?.autopilot ?? null;
  } finally {
    await client.end();
  }
}

export async function userExists(userId: string): Promise<boolean> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT 1 FROM users WHERE id = $1`, [userId]);
    return rows.length > 0;
  } finally {
    await client.end();
  }
}

// Pushes a person's checking balance down (cents), so the forecast dips under its cushion.
export async function setCheckingBalance(userId: string, cents: number): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `UPDATE accounts SET current_balance_cents = $2, available_balance_cents = $2
       WHERE user_id = $1 AND subtype = 'checking'`,
      [userId, cents],
    );
  } finally {
    await client.end();
  }
}

// A payment-app transfer on the person's checking account (positive is money out).
export async function addTransfer(
  userId: string,
  transfer: { date: string; amountCents: number; description: string },
): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO transactions (id, user_id, account_id, source, date, amount_cents, description,
                                 pfc_primary, pfc_detailed, pending, updated_at)
       SELECT $1, $2, a.id, 'plaid', $3::date, $4, $5, 'TRANSFER_OUT', 'TRANSFER_OUT_ACCOUNT_TRANSFER', false, now()
       FROM accounts a WHERE a.user_id = $2 AND a.subtype = 'checking' LIMIT 1`,
      [
        `t${crypto.randomUUID()}`,
        userId,
        transfer.date,
        transfer.amountCents,
        transfer.description,
      ],
    );
  } finally {
    await client.end();
  }
}

// A payment on the person's checking account, with the description a dealer add-on would have
// (positive is money out), for the car loan add-on tests.
export async function addPayment(
  userId: string,
  payment: { date: string; amountCents: number; description: string },
): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO transactions (id, user_id, account_id, source, date, amount_cents, description,
                                 pfc_primary, pfc_detailed, pending, updated_at)
       SELECT $1, $2, a.id, 'plaid', $3::date, $4, $5, 'GENERAL_MERCHANDISE', 'GENERAL_MERCHANDISE_OTHER_GENERAL_MERCHANDISE', false, now()
       FROM accounts a WHERE a.user_id = $2 AND a.subtype = 'checking' LIMIT 1`,
      [`t${crypto.randomUUID()}`, userId, payment.date, payment.amountCents, payment.description],
    );
  } finally {
    await client.end();
  }
}

// Posts one of Jane's chat messages as the app stores them (a reply with refs.options, say),
// for a test that needs one Claude would write: there's no Anthropic key in tests.
// A policy Jane found in the payments, not confirmed yet.
export async function addFoundPolicy(userId: string, kind: string, carrier: string): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO insurance_policies
         (id, user_id, kind, carrier, status, source, premium_cents, premium_frequency, updated_at)
       VALUES ($1, $2, $3, $4, 'found', 'payments', 1200, 'monthly', now())`,
      [`e2e-found-${userId}`, userId, kind, carrier],
    );
  } finally {
    await client.end();
  }
}

export async function addJaneMessage(
  userId: string,
  message: { kind: string; body: string; refs: object; actions: object[] },
): Promise<string> {
  const id = `e2em${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      // Stamped by this machine's clock, as the app stamps its own (the database's may lag).
      `INSERT INTO jane_messages (id, user_id, kind, body, refs, actions, dedupe_key, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $1, $7)`,
      [
        id,
        userId,
        message.kind,
        message.body,
        JSON.stringify(message.refs),
        JSON.stringify(message.actions),
        new Date(),
      ],
    );
  } finally {
    await client.end();
  }
  return id;
}

// Turns two-factor on for a user (a placeholder secret: tests only check that a code is
// asked for, never enter a right one).
export async function enableTwoFactor(userId: string): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `UPDATE users SET mfa_enabled_at = now(), mfa_secret_encrypted = 'e2e-placeholder' WHERE id = $1`,
      [userId],
    );
  } finally {
    await client.end();
  }
}

// Another signed-in session for a user, as if on a second device (spec step 73).
export async function addSession(
  userId: string,
  userAgent: string,
): Promise<{ id: string; sessionToken: string }> {
  const id = `s${crypto.randomUUID().replaceAll("-", "")}`;
  const sessionToken = `e2e-session-${id}`;
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO sessions (id, session_token, user_id, expires, user_agent, last_seen_at)
       VALUES ($1, $2, $3, now() + interval '1 day', $4, now() - interval '3 hours')`,
      [id, sessionToken, userId, userAgent],
    );
  } finally {
    await client.end();
  }
  return { id, sessionToken };
}

// A linked bank whose sign-in has lapsed (Plaid's ITEM_LOGIN_REQUIRED), with one account.
export async function addBankNeedingSignIn(userId: string, name: string): Promise<void> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO plaid_items (id, user_id, plaid_item_id, access_token_encrypted, institution_name, status, last_synced_at, updated_at)
       VALUES ($1, $2, $3, 'not-a-token', $4, 'login_required', now() - interval '3 days', now())`,
      [`pi${id}`, userId, `e2e-item-${id}`, name],
    );
  } finally {
    await client.end();
  }
}

// Read-only mode: only the demo bank (and trial people) get the concierge flow, so a test of
// the team's queue makes its CSV import count as the demo bank: its accounts as the demo
// bank's, under a demo item.
export async function treatAsDemoBank(userId: string): Promise<void> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO plaid_items (id, user_id, plaid_item_id, access_token_encrypted, institution_name, updated_at)
       VALUES ($1, $2, $3, 'demo-token', 'Demo Bank', now())`,
      [`pi${id}`, userId, `demo-e2e-${id}`],
    );
    await client.query(`UPDATE accounts SET source = 'plaid' WHERE user_id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

export async function sessionExists(id: string): Promise<boolean> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT 1 FROM sessions WHERE id = $1`, [id]);
    return rows.length > 0;
  } finally {
    await client.end();
  }
}

// The first scan of a demo-bank person has two parts: the chat opens once the brief is in, and
// the sectors' work (insurance shopping, the agenda, the numbers saved for Claude) finishes
// after. The last thing it does is save the numbers for Claude (a "primer" row), so a test that
// needs all of it waits for that, not for the chat to open.
export async function waitForFullScan(userId: string, timeoutMs = 150_000): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM jane_preferences WHERE user_id = $1 AND kind = 'system' AND key = 'primer'`,
        [userId],
      );
      if (rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("The first scan did not finish (no saved numbers for Claude).");
  } finally {
    await client.end();
  }
}

// A change the person made themselves and marked done (a do-it-yourself decision), so Home's
// Saved tile says "Saved so far" and opens on where it came from.
export async function addSavedChange(
  userId: string,
  { title, annualCents }: { title: string; annualCents: number },
): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const finding = `e2e-finding-${userId}-${annualCents}`;
    await client.query(
      `INSERT INTO findings (id, user_id, type, key, title, confidence, status, updated_at)
       VALUES ($1, $2, 'subscription_review', $3, $4, 'high', 'approved', now())`,
      [finding, userId, `e2e:${annualCents}`, title],
    );
    await client.query(
      `INSERT INTO decisions (id, finding_id, user_id, choice, card_snapshot, diy_done_at)
       VALUES ($1, $2, $3, 'diy', $4, now())`,
      [
        `e2e-decision-${userId}-${annualCents}`,
        finding,
        userId,
        JSON.stringify({
          title,
          annualSavingsCents: annualCents,
          actionType: "cancel_subscription",
        }),
      ],
    );
  } finally {
    await client.end();
  }
}

// Money found for the share card (src/lib/share-card.ts): a checked-in account with a few
// charges and one open finding worth $1,234.56 a year, with detection already done.
export async function addFoundMoney(userId: string): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const account = `a${crypto.randomUUID().replaceAll("-", "")}`;
    await client.query(
      `INSERT INTO accounts (id, user_id, source, name, mask, type, subtype, current_balance_cents, updated_at)
       VALUES ($1, $2, 'csv', 'Chase Total Checking', '4417', 'depository', 'checking', 876543, now())`,
      [account, userId],
    );
    for (let month = 1; month <= 3; month += 1) {
      await client.query(
        `INSERT INTO transactions (id, user_id, account_id, source, date, amount_cents, description, pending, updated_at)
         VALUES ($1, $2, $3, 'csv', (now() - make_interval(months => $4))::date, 3500, 'MONTHLY SERVICE FEE', false, now())`,
        [`t${crypto.randomUUID()}`, userId, account, month],
      );
    }
    await client.query(
      `INSERT INTO findings (id, user_id, type, key, title, confidence, annual_savings_cents, evidence, updated_at)
       VALUES ($1, $2, 'bank_fees', 'account:fees', 'Monthly service fees', 'high', 123456, '{}', now())`,
      [`f${crypto.randomUUID()}`, userId],
    );
    await client.query(`UPDATE users SET first_detection_at = now() WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

// Idle cash on a real account (a CSV one, so read-only): a checking account holding more than three
// months of spending, and the finding the detector makes of it (src/detection/rules/idle-cash.ts),
// its figures adding up as the rule's do, with detection already done. No fixture makes one (the
// messy bank is under its cushion), and the Jane Cash waitlist shows on an idle-cash card and its
// plan item (spec step 298). Returns the finding's id.
export async function addIdleCash(userId: string): Promise<string> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const account = `a${id}`;
  const finding = `f${id}`;
  const balanceCents = 2_500_000;
  const monthlyCents = 300_000;
  const cushionCents = monthlyCents * IDLE_CASH_MONTHS_OF_SPENDING;
  const setAsideCents = 0;
  const excessCents = balanceCents - cushionCents - setAsideCents;
  // No card charging interest, so it could earn the gap between the two rates (idleCashOf).
  const earnsCents = Math.round(
    (excessCents * (REFERENCE_HIGH_YIELD_RATE_BPS - ASSUMED_CURRENT_RATE_BPS)) / 10_000,
  );
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO accounts (id, user_id, source, name, mask, type, subtype, current_balance_cents, updated_at)
       VALUES ($1, $2, 'csv', 'Everyday Checking', '6021', 'depository', 'checking', $3, now())`,
      [account, userId, balanceCents],
    );
    await client.query(
      `INSERT INTO findings (id, user_id, type, key, title, confidence, annual_savings_cents, amount_cents, evidence, updated_at)
       VALUES ($1, $2, 'idle_cash', 'depository', $3, 'high', $4, $5, $6, now())`,
      [
        finding,
        userId,
        `${formatCents(excessCents)} more cash than ${IDLE_CASH_MONTHS_OF_SPENDING} months of spending`,
        earnsCents,
        excessCents,
        JSON.stringify({
          accounts: [{ id: account, name: "Everyday Checking", balanceCents }],
          totalBalanceCents: balanceCents,
          averageMonthlySpendingCents: monthlyCents,
          cushionCents,
          setAsideCents,
          excessCents,
          referenceRateBps: REFERENCE_HIGH_YIELD_RATE_BPS,
          assumedCurrentRateBps: ASSUMED_CURRENT_RATE_BPS,
        }),
      ],
    );
    await client.query(`UPDATE users SET first_detection_at = now() WHERE id = $1`, [userId]);
  } finally {
    await client.end();
  }
  return finding;
}

// The person's share code, and the funnel events counted for it so far.
export async function shareInvite(
  userId: string,
): Promise<{ code: string; card: string; sent: number; opened: number } | null> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT i.code, i.card_kind || ':' || i.card_value AS card,
         (SELECT count(*) FROM analytics_events e WHERE e.name = 'invite_sent' AND e.properties->>'invite_id' = i.id)::int AS sent,
         (SELECT count(*) FROM analytics_events e WHERE e.name = 'invite_opened' AND e.properties->>'invite_id' = i.id)::int AS opened
       FROM invite_codes i WHERE i.shared_by_id = $1`,
      [userId],
    );
    return rows[0] ?? null;
  } finally {
    await client.end();
  }
}

export async function deleteShareInvite(userId: string): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DELETE FROM invite_codes WHERE shared_by_id = $1`, [userId]);
  } finally {
    await client.end();
  }
}

// A real (not demo) account with ten months of a client's pay and one deposit that isn't income, for
// the tax left to cover. Made-up names.
export async function addFreelancer(userId: string): Promise<void> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const account = `tax-aside-${userId}`;
    await client.query(
      `INSERT INTO accounts (id, user_id, source, name, type, subtype, current_balance_cents, updated_at)
       VALUES ($1, $2, 'csv', 'Checking', 'depository', 'checking', 6000000, now())`,
      [account, userId],
    );
    const rows = [
      ...["01", "02", "03", "04", "05", "06", "07", "08", "09", "10"].map(
        (m) => [`${new Date().getUTCFullYear()}-${m}-15`, -500000, "BRIGHTLEAF MEDIA"] as const,
      ),
      [`${new Date().getUTCFullYear()}-03-02`, -1000000, "AUNT ROSE"] as const,
    ];
    for (const [date, cents, description] of rows)
      await client.query(
        `INSERT INTO transactions (id, user_id, account_id, source, dedupe_key, date, amount_cents,
           description, merchant_name, pfc_primary, pfc_detailed, category_source, updated_at)
         VALUES ($1, $2, $3, 'csv', $1, $4, $5, $6, $6, 'INCOME', 'INCOME_CONTRACTOR', 'rule', now())`,
        [`${account}-${date}-${description}`, userId, account, date, cents, description],
      );
    await client.query(
      `INSERT INTO tax_profiles (id, user_id, filing_status, state, children_under_17, other_dependants, answered, updated_at)
       VALUES ($1, $2, 'single', 'TX', 0, 0, ARRAY['filingStatus','state','dependants'], now())`,
      [`tax-aside-${userId}`, userId],
    );
  } finally {
    await client.end();
  }
}

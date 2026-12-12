import { Client } from "pg";
import { accountHash, normalizeAccount } from "../src/lib/bills/account";
import { E2E_DATABASE_URL } from "./db";

process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

// The number the made-up bill is given for the letters' specs: its real keyed hash (as the app works it
// out, with the bill's vendor), so that typing it in the form is the right number.
export const LETTER_ACCOUNT = "8812 4470 0931";

export async function makeLetterable(billId: string): Promise<{ vendorKey: string }> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ vendor_key: string | null }>(
      "SELECT vendor_key FROM business_bills WHERE id = $1",
      [billId],
    );
    const vendorKey = rows[0]?.vendor_key ?? "other";
    await client.query(
      `UPDATE business_bills SET vendor_key = $2, vendor_name_on_bill = COALESCE(vendor_name_on_bill, 'Comcast Business'),
         account_hash = $3, account_last4 = '0931', status = 'read' WHERE id = $1`,
      [billId, vendorKey, accountHash(normalizeAccount(LETTER_ACCOUNT)!.normalized, vendorKey)],
    );
    return { vendorKey };
  } finally {
    await client.end();
  }
}

// Whether any text the app wrote about this person (audit events, analytics) holds the string.
export async function recordsHold(userId: string, needle: string): Promise<boolean> {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      `SELECT 1 FROM audit_log WHERE (actor_id = $1 OR target_id = $1 OR metadata::text LIKE '%' || $1 || '%') AND
         (metadata::text LIKE '%' || $2 || '%' OR target_id LIKE '%' || $2 || '%')
       UNION ALL SELECT 1 FROM analytics_events WHERE user_id = $1 AND properties::text LIKE '%' || $2 || '%'`,
      [userId, needle],
    );
    return rows.length > 0;
  } finally {
    await client.end();
  }
}

export async function letterRows(userId: string) {
  const client = new Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT * FROM permission_letters WHERE user_id = $1 ORDER BY signed_at",
      [userId],
    );
    return rows as Record<string, unknown>[];
  } finally {
    await client.end();
  }
}

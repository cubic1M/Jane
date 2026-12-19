-- The Jane Cash waitlist (spec step 298): one new table. One row per person who joined it, keyed on
-- the person, so a second join finds the row and adds nothing. Who and when, and nothing else: never
-- an amount, a rate or a balance. Additive: one new table and nothing else, no change to any existing
-- table, no backfill. Safe for the code running now, which does not read or write it. It has user_id
-- and is deleted with its user; row-level security reaches it by user_id (scripts/rls-protect.mjs,
-- docs/security/rls.md). Not the beta's sign-up list (`waitlist`, kept by email).
CREATE TABLE "jane_cash_waitlist" (
    "user_id" TEXT NOT NULL,
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jane_cash_waitlist_pkey" PRIMARY KEY ("user_id")
);

ALTER TABLE "jane_cash_waitlist" ADD CONSTRAINT "jane_cash_waitlist_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

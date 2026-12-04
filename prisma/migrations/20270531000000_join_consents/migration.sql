-- The texting sign-up (/join): one new table for the two boxes a person ticks there, the permission
-- to contact companies and the agreement to text messages at a number. One row per box each time
-- it is given, with the words shown and their version; a newer grant stamps revoked_at on the old
-- row. Additive: one new table and nothing else, no change to any existing table, no backfill. Safe
-- for the code running now, which does not read or write it. It has user_id and is deleted with its
-- user; row-level security reaches it by user_id (scripts/rls-protect.mjs, docs/security/rls.md).
CREATE TABLE "join_consents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "phone" TEXT,
    "shown_text" TEXT NOT NULL,
    "text_version" TEXT NOT NULL,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "ip" TEXT,
    "user_agent" TEXT,

    CONSTRAINT "join_consents_pkey" PRIMARY KEY ("id")
);

-- The read path: a person's consents, by box.
CREATE INDEX "join_consents_user_id_kind_idx" ON "join_consents"("user_id", "kind");

ALTER TABLE "join_consents" ADD CONSTRAINT "join_consents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

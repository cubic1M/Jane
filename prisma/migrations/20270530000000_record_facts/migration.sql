-- What Jane knows about a person for filling things in (prefill system, build step 1): one new
-- table. Each row is one fact the person told Jane or copied from their own account, about
-- themselves, one merchant or one bank (a name on a subscription, a support email), with the
-- person's own day it was true. A newer answer replaces the one row in place, so a corrected value
-- leaves no old copy. Additive: one new table and nothing else, no change to any existing table,
-- no backfill. Safe for the code running now, which does not read or write it. It has user_id and
-- is deleted with its user; row-level security reaches it by user_id (scripts/rls-protect.mjs,
-- docs/security/rls.md). Never holds a card number, password, bank account or routing number, SSN
-- or other government id, or a Plaid token (the code that writes it refuses those).
CREATE TABLE "record_facts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "subject_key" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "origin" TEXT NOT NULL,
    "as_of" DATE NOT NULL,
    "confidence" INTEGER NOT NULL,
    "source_ref" TEXT,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_facts_pkey" PRIMARY KEY ("id")
);

-- One row per fact, subject and origin: the place a replace lands.
CREATE UNIQUE INDEX "record_facts_user_id_subject_kind_subject_key_key_origin_key" ON "record_facts"("user_id", "subject_kind", "subject_key", "key", "origin");

-- The read path: a person's facts in one area.
CREATE INDEX "record_facts_user_id_area_idx" ON "record_facts"("user_id", "area");

ALTER TABLE "record_facts" ADD CONSTRAINT "record_facts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

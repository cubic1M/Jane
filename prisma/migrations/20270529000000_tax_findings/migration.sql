-- What the tax rule engine found, one row per person, tax year and rule (tax roadmap 1.8, step T12):
-- the engine's verdict (yes, unknown or no), the range it priced, the facts it is still waiting for
-- and the trace behind it. Additive: one new table and nothing else, no change to any existing
-- table, no backfill (the next scan after the code ships fills it; the rule catalogue is empty
-- until the credit steps). Safe for the code running now, which does not read or write it. It has
-- user_id and is deleted with its user; row-level security reaches it by user_id
-- (scripts/rls-protect.mjs, docs/security/rls.md). The trace holds the told facts the verdict read,
-- so Forget deletes these rows in the code that ships next.
CREATE TABLE "tax_findings" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "tax_year" INTEGER NOT NULL,
    "rule_id" TEXT NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "params_version" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "claimant" TEXT NOT NULL,
    "amount_low_cents" INTEGER NOT NULL DEFAULT 0,
    "amount_high_cents" INTEGER NOT NULL DEFAULT 0,
    "missing" TEXT[],
    "trace" JSONB NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_evaluated_at" TIMESTAMPTZ(3) NOT NULL,
    "shown_outcome" TEXT,
    "shown_high_cents" INTEGER,
    "shown_fingerprint" TEXT,
    "shown_at" TIMESTAMPTZ(3),

    CONSTRAINT "tax_findings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tax_findings_user_id_tax_year_rule_id_key" ON "tax_findings"("user_id", "tax_year", "rule_id");

ALTER TABLE "tax_findings" ADD CONSTRAINT "tax_findings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

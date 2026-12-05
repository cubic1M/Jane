-- The negotiation engine, part 1: an append-only log per action (case_events), one row per thing
-- that happened to it, numbered 1, 2, 3. Additive: one new table, its indexes and one trigger on
-- that table; no change to any existing table, no backfill. Safe for the code running now, which
-- does not read or write it. It has user_id and is deleted with its user; row-level security
-- reaches it by user_id (scripts/rls-protect.mjs, docs/security/rls.md).
--
-- There is deliberately no foreign key to actions: taking an approval back deletes its queued
-- action, and what was logged about it stays until the person goes.
CREATE TABLE "case_events" (
    "id" TEXT NOT NULL,
    "action_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "channel" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "dedupe_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_events_pkey" PRIMARY KEY ("id")
);

-- One number per action: two writers can't both be the third thing that happened.
CREATE UNIQUE INDEX "case_events_action_id_seq_key" ON "case_events"("action_id", "seq");

-- Our own key, or the provider's message id: the same thing is never logged twice.
CREATE UNIQUE INDEX "case_events_dedupe_key_key" ON "case_events"("dedupe_key");

CREATE INDEX "case_events_user_id_idx" ON "case_events"("user_id");

ALTER TABLE "case_events" ADD CONSTRAINT "case_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append only, held by the database: no row is ever changed, and a row is removed only by its
-- person's removal. The foreign key's cascade runs after the user row is gone, so a removal that
-- finds the person still there is somebody else's.
CREATE FUNCTION case_events_append_only() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'case_events is append-only';
END
$fn$;

CREATE TRIGGER case_events_append_only
  BEFORE UPDATE OR DELETE ON "case_events"
  FOR EACH ROW EXECUTE FUNCTION case_events_append_only();

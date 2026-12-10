-- The negotiation engine's decision record (case_decisions): one row per choice made on an action,
-- with every option that was considered, the one chosen and why, numbered 1, 2, 3. Additive: one
-- new table, its indexes and one trigger on that table; no change to any existing table, no
-- backfill. Safe for the code running now, which does not read or write it. It has user_id and is
-- deleted with its user; row-level security reaches it by user_id (scripts/rls-protect.mjs,
-- docs/security/rls.md).
--
-- Like case_events, there is deliberately no foreign key to actions: taking an approval back deletes
-- its queued action, and what was decided about it stays until the person goes.
CREATE TABLE "case_decisions" (
    "id" TEXT NOT NULL,
    "action_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "point" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "chosen" TEXT NOT NULL,
    "why" JSONB NOT NULL DEFAULT '[]',
    "decided_by" TEXT NOT NULL,
    "facts" JSONB NOT NULL DEFAULT '{}',
    "ai" JSONB,
    -- The case_events row (action_id, seq) this choice led to; empty when it led to none.
    "event_seq" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_decisions_pkey" PRIMARY KEY ("id")
);

-- One number per action.
CREATE UNIQUE INDEX "case_decisions_action_id_seq_key" ON "case_decisions"("action_id", "seq");

CREATE INDEX "case_decisions_user_id_idx" ON "case_decisions"("user_id");

ALTER TABLE "case_decisions" ADD CONSTRAINT "case_decisions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append only, held by the database, as case_events is: no row is ever changed, and a row is
-- removed only by its person's removal.
CREATE FUNCTION case_decisions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'case_decisions is append-only';
END
$fn$;

CREATE TRIGGER case_decisions_append_only
  BEFORE UPDATE OR DELETE ON "case_decisions"
  FOR EACH ROW EXECUTE FUNCTION case_decisions_append_only();

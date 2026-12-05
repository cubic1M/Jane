-- The negotiation engine, part 1: the ordered attempts on an action (case_steps), and which one an
-- event in the log happened in (case_events.step_id). Additive: one new type, one new table with
-- its indexes, and one new column with no default on a table nothing reads yet; no backfill. Safe
-- for the code running now. case_steps has user_id and is deleted with its user or its action;
-- row-level security reaches it by user_id (scripts/rls-protect.mjs, docs/security/rls.md).
CREATE TYPE "case_step_status" AS ENUM ('planned', 'running', 'waiting', 'done', 'failed', 'skipped');

CREATE TABLE "case_steps" (
    "id" TEXT NOT NULL,
    "action_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "status" "case_step_status" NOT NULL DEFAULT 'planned',
    "scheduled_at" TIMESTAMPTZ(3),
    "deadline_at" TIMESTAMPTZ(3),
    "result" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_steps_pkey" PRIMARY KEY ("id")
);

-- One attempt per place in the order.
CREATE UNIQUE INDEX "case_steps_action_id_position_key" ON "case_steps"("action_id", "position");

CREATE INDEX "case_steps_user_id_idx" ON "case_steps"("user_id");

ALTER TABLE "case_steps" ADD CONSTRAINT "case_steps_action_id_fkey" FOREIGN KEY ("action_id") REFERENCES "actions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "case_steps" ADD CONSTRAINT "case_steps_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- No foreign key: a log row is never changed, and outlives a step that goes with its action.
ALTER TABLE "case_events" ADD COLUMN "step_id" TEXT;

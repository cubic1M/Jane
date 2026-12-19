-- Gate 1's #6 (spec step 299): one new table for the founders' entries of how many linked people
-- they asked whether they'd let their own AI act on a Jane account, how many said yes, and the day
-- they asked. Two numbers and a day: no names and no user_id, so it is tied to no person and
-- row-level security gives the person's role nothing of it (scripts/rls-protect.mjs,
-- docs/security/rls.md). Additive: one new table and nothing else, no change to any existing table,
-- no backfill. Safe for the code running now, which does not read or write it.
CREATE TABLE "gate_one_ai_answers" (
    "id" TEXT NOT NULL,
    "asked" INTEGER NOT NULL,
    "said_yes" INTEGER NOT NULL,
    "asked_on" DATE NOT NULL,
    "entered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gate_one_ai_answers_pkey" PRIMARY KEY ("id")
);

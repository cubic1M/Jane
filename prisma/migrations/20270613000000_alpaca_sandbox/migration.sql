-- Alpaca's sandbox (spec step 302). Only adds: one nullable column and one new table. No check:
-- the consent record's are pinned by its test, and the list of a partner's documents is its own.
SET LOCAL lock_timeout = '5s';

-- Which of the partner's documents an agreement row is, by the partner's own name for it (Alpaca's
-- customer_agreement), sent to the partner with its signed_at, ip_address and revision. Null on
-- every other kind of row.
ALTER TABLE "connector_consents" ADD COLUMN "agreement" TEXT;

-- Where each of a partner's event streams was read up to (src/lib/connectors/alpaca/events.ts): the
-- last event id a read went past, when that event happened and when the stream was last read. No
-- user_id and no person in it, so only the system's door reaches it (docs/security/rls.md).
CREATE TABLE "connector_event_cursors" (
    "stream" TEXT NOT NULL,
    "cursor" TEXT,
    "event_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connector_event_cursors_pkey" PRIMARY KEY ("stream")
);

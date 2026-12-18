-- The consent record (spec step 309): connector_consents holds every permission on the account,
-- told apart by kind. Only adds: nullable columns, one with a default (so every old row reads as an
-- adapter consent, never as a grant), and NOT VALID checks, which hold for every new or changed row
-- and scan nothing. No check on kind itself: the list of kinds lives in code (CONSENT_KINDS), since
-- widening a check later would mean dropping it. Who proposed a move goes on connector_actions.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "connector_consents" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'connector';
ALTER TABLE "connector_consents" ADD COLUMN "revoked_reason" TEXT;
ALTER TABLE "connector_consents" ADD COLUMN "grantee" TEXT;
ALTER TABLE "connector_consents" ADD COLUMN "agreement_revision" TEXT;
ALTER TABLE "connector_consents" ADD COLUMN "max_move_cents" INTEGER;
ALTER TABLE "connector_consents" ADD COLUMN "max_day_cents" INTEGER;
ALTER TABLE "connector_consents" ADD COLUMN "max_moves_per_day" INTEGER;
ALTER TABLE "connector_consents" ADD COLUMN "expires_at" TIMESTAMPTZ(3);

ALTER TABLE "connector_actions" ADD COLUMN "grant_id" TEXT;

-- A new kind keeps the words shown and their version; an agreement where it was signed from and the
-- partner's revision; a grant its AI and its expiry; and no limit is negative.
ALTER TABLE "connector_consents" ADD CONSTRAINT "ck_connector_consents_words_kept" CHECK (kind = 'connector' OR (shown_text IS NOT NULL AND text_version IS NOT NULL)) NOT VALID;
ALTER TABLE "connector_consents" ADD CONSTRAINT "ck_connector_consents_agreement_signed" CHECK (kind <> 'agreement' OR (ip IS NOT NULL AND agreement_revision IS NOT NULL)) NOT VALID;
ALTER TABLE "connector_consents" ADD CONSTRAINT "ck_connector_consents_grant_named" CHECK (kind <> 'grant' OR (grantee IS NOT NULL AND expires_at IS NOT NULL)) NOT VALID;
ALTER TABLE "connector_consents" ADD CONSTRAINT "ck_connector_consents_limits_not_negative" CHECK (COALESCE(max_move_cents, 0) >= 0 AND COALESCE(max_day_cents, 0) >= 0 AND COALESCE(max_moves_per_day, 0) >= 0) NOT VALID;

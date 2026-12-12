-- The permission letter, part 1: the table a signed letter is kept in (src/lib/letters, behind
-- BUSINESS=1). A letter is what a business signed so that Jane may speak to its phone or internet
-- vendor about one account. Additive only: one new table, its indexes, foreign keys, a check and one
-- trigger on that table; no existing table, column or row is touched, and nothing reads or writes it
-- yet, so it is safe for the code running now. It has user_id and goes with its user; row-level
-- security reaches it by user_id (scripts/rls-protect.mjs, docs/security/rls.md).
--
-- The account number is only in account_number_enc (encrypted); `text` has the token {ACCOUNT}
-- where it stood. bill_id is set to null if the bill is deleted: a signed letter stays.
CREATE TABLE "permission_letters" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "bill_id" TEXT,
    "vendor_key" TEXT NOT NULL,
    "vendor_name" TEXT NOT NULL,
    "account_hash" TEXT NOT NULL,
    "account_last4" TEXT NOT NULL,
    "account_number_enc" TEXT NOT NULL,
    "business_name" TEXT NOT NULL,
    "business_address" TEXT NOT NULL,
    "service_address" TEXT,
    "signer_name" TEXT NOT NULL,
    "signer_title" TEXT NOT NULL,
    "signer_sign_in_email" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "contact_email" TEXT NOT NULL,
    "agent_legal_name" TEXT NOT NULL,
    "agent_address" TEXT NOT NULL,
    "agent_phone" TEXT NOT NULL,
    "agent_email" TEXT NOT NULL,
    "template_version" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "text_sha256" TEXT NOT NULL,
    "signed_at" TIMESTAMPTZ(3) NOT NULL,
    "signed_on" DATE NOT NULL,
    "expires_on" DATE NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_on" DATE,

    CONSTRAINT "permission_letters_pkey" PRIMARY KEY ("id"),
    -- Ended means both the moment and the day, or neither; and it never ends before it was signed.
    CONSTRAINT "permission_letters_revoked_both" CHECK (("revoked_at" IS NULL) = ("revoked_on" IS NULL)),
    CONSTRAINT "permission_letters_days_in_order" CHECK ("expires_on" >= "signed_on")
);

CREATE INDEX "permission_letters_user_id_vendor_key_account_hash_idx" ON "permission_letters"("user_id", "vendor_key", "account_hash");
CREATE INDEX "permission_letters_user_id_signed_at_idx" ON "permission_letters"("user_id", "signed_at");

ALTER TABLE "permission_letters" ADD CONSTRAINT "permission_letters_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "permission_letters" ADD CONSTRAINT "permission_letters_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "permission_letters" ADD CONSTRAINT "permission_letters_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "business_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A signed letter never changes, held by the database. The one change allowed is ending it: revoked_at
-- and revoked_on, set together, once. The other is the bill link going to null when the bill is
-- deleted (the foreign key's own update). A row is removed only by its person's removal; the cascade
-- runs after the user row is gone (the same test case_events' trigger uses), so a removal that finds
-- the person still there is somebody else's.
CREATE FUNCTION permission_letters_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'permission_letters rows are never deleted on their own';
  END IF;
  IF (to_jsonb(NEW) - 'revoked_at' - 'revoked_on' - 'bill_id')
       IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at' - 'revoked_on' - 'bill_id') THEN
    RAISE EXCEPTION 'a signed permission letter is never changed';
  END IF;
  IF NEW.bill_id IS NOT NULL AND NEW.bill_id IS DISTINCT FROM OLD.bill_id THEN
    RAISE EXCEPTION 'a signed permission letter is never moved to another bill';
  END IF;
  IF OLD.revoked_at IS NOT NULL
     AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_on IS DISTINCT FROM OLD.revoked_on) THEN
    RAISE EXCEPTION 'a permission letter is ended once';
  END IF;
  RETURN NEW;
END
$fn$;

CREATE TRIGGER permission_letters_guard
  BEFORE UPDATE OR DELETE ON "permission_letters"
  FOR EACH ROW EXECUTE FUNCTION permission_letters_guard();

-- The bill check, part 1: the tables a business's phone or internet bill is read into
-- (src/lib/bills, behind BUSINESS=1). Additive only: seven new tables with their indexes and foreign
-- keys; no existing table, column or row is touched, and nothing reads or writes them yet, so it is
-- safe for the code running now. Every table has user_id (the owner) and is deleted with its user;
-- the children are also deleted with their bill. Row-level security reaches each by user_id
-- (scripts/rls-protect.mjs, docs/security/rls.md). business_bill_files holds the encrypted upload
-- on its own so that no list of bills can select it.
-- CreateTable
CREATE TABLE "businesses" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "businesses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_bills" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "business_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'uploaded',
    "status_reason" TEXT,
    "check_level" TEXT NOT NULL DEFAULT 'image',
    "vendor_key" TEXT,
    "vendor_name_on_bill" TEXT,
    "account_hash" TEXT,
    "account_last4" TEXT,
    "invoice_number" TEXT,
    "bill_date" DATE,
    "period_start" DATE,
    "period_end" DATE,
    "due_date" DATE,
    "contract_end_date" DATE,
    "previous_balance_cents" INTEGER,
    "payments_cents" INTEGER,
    "new_charges_cents" INTEGER,
    "total_due_cents" INTEGER,
    "page_count" INTEGER NOT NULL DEFAULT 0,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "file_sha256" TEXT NOT NULL,
    "reader_model" TEXT,
    "read_at" TIMESTAMPTZ(3),
    "handle_clicked_at" TIMESTAMPTZ(3),
    "uploaded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "business_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_bill_files" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "encrypted_bytes" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_bill_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_bill_lines" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "page" INTEGER NOT NULL,
    "section_heading" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quote" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "is_subtotal" BOOLEAN NOT NULL DEFAULT false,
    "period_start" DATE,
    "period_end" DATE,
    "service_position" INTEGER,
    "charge_class" TEXT NOT NULL,
    "class_source" TEXT NOT NULL,
    "quote_level" TEXT,
    "source_url" TEXT,

    CONSTRAINT "business_bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_bill_services" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "page" INTEGER NOT NULL,
    "quote" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT,
    "speed_down_mbps" INTEGER,
    "speed_up_mbps" INTEGER,
    "line_count" INTEGER,
    "phone_number" TEXT,
    "equipment" TEXT,
    "service_address" TEXT,
    "quote_level" TEXT,

    CONSTRAINT "business_bill_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_bill_notes" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "page" INTEGER NOT NULL,
    "quote" TEXT NOT NULL,
    "line_position" INTEGER,
    "kind" TEXT NOT NULL,
    "on_date" DATE,
    "quote_level" TEXT,

    CONSTRAINT "business_bill_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "business_bill_findings" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL DEFAULT 0,
    "per" TEXT NOT NULL,
    "confidence_pct" INTEGER NOT NULL,
    "line_ids" TEXT[],
    "note_ids" TEXT[],
    "facts" JSONB NOT NULL DEFAULT '{}',
    "rule_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_bill_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "businesses_user_id_idx" ON "businesses"("user_id");

-- CreateIndex
CREATE INDEX "business_bills_user_id_bill_date_idx" ON "business_bills"("user_id", "bill_date");

-- CreateIndex
CREATE INDEX "business_bills_business_id_idx" ON "business_bills"("business_id");

-- CreateIndex
CREATE UNIQUE INDEX "business_bills_user_id_file_sha256_key" ON "business_bills"("user_id", "file_sha256");

-- CreateIndex
CREATE UNIQUE INDEX "business_bill_files_bill_id_key" ON "business_bill_files"("bill_id");

-- CreateIndex
CREATE INDEX "business_bill_files_user_id_idx" ON "business_bill_files"("user_id");

-- CreateIndex
CREATE INDEX "business_bill_lines_user_id_idx" ON "business_bill_lines"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "business_bill_lines_bill_id_position_key" ON "business_bill_lines"("bill_id", "position");

-- CreateIndex
CREATE INDEX "business_bill_services_user_id_idx" ON "business_bill_services"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "business_bill_services_bill_id_position_key" ON "business_bill_services"("bill_id", "position");

-- CreateIndex
CREATE INDEX "business_bill_notes_user_id_idx" ON "business_bill_notes"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "business_bill_notes_bill_id_position_key" ON "business_bill_notes"("bill_id", "position");

-- CreateIndex
CREATE INDEX "business_bill_findings_user_id_idx" ON "business_bill_findings"("user_id");

-- CreateIndex
CREATE INDEX "business_bill_findings_bill_id_idx" ON "business_bill_findings"("bill_id");

-- AddForeignKey
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bills" ADD CONSTRAINT "business_bills_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bills" ADD CONSTRAINT "business_bills_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_files" ADD CONSTRAINT "business_bill_files_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_files" ADD CONSTRAINT "business_bill_files_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "business_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_lines" ADD CONSTRAINT "business_bill_lines_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_lines" ADD CONSTRAINT "business_bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "business_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_services" ADD CONSTRAINT "business_bill_services_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_services" ADD CONSTRAINT "business_bill_services_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "business_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_notes" ADD CONSTRAINT "business_bill_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_notes" ADD CONSTRAINT "business_bill_notes_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "business_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_findings" ADD CONSTRAINT "business_bill_findings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "business_bill_findings" ADD CONSTRAINT "business_bill_findings_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "business_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;


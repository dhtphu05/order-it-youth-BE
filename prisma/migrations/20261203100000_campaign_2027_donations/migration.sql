CREATE TYPE "CampaignDonationDonorType" AS ENUM ('student', 'guest');
CREATE TYPE "CampaignDonationStatus" AS ENUM ('PENDING', 'CONFIRMED');

CREATE TABLE "campaign_2027_donations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "transfer_code" VARCHAR(21) NOT NULL,
    "idempotency_hash" CHAR(64) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "donor_type" "CampaignDonationDonorType" NOT NULL,
    "full_name" VARCHAR(120),
    "student_id" VARCHAR(20),
    "student_class" VARCHAR(60),
    "amount" INTEGER NOT NULL CHECK ("amount" >= 5000),
    "status" "CampaignDonationStatus" NOT NULL DEFAULT 'PENDING',
    "bank_code" CHAR(6) NOT NULL,
    "bank_name" VARCHAR(120) NOT NULL,
    "account_number" VARCHAR(19) NOT NULL,
    "account_name" VARCHAR(120) NOT NULL,
    "bank_transaction_ref" VARCHAR(120),
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_2027_donations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "campaign_2027_donations_student_details_check" CHECK (
        ("donor_type" = 'student' AND "full_name" IS NOT NULL AND "student_id" IS NOT NULL AND "student_class" IS NOT NULL)
        OR ("donor_type" = 'guest' AND "student_id" IS NULL AND "student_class" IS NULL)
    ),
    CONSTRAINT "campaign_2027_donations_confirmed_fields_check" CHECK (
        ("status" = 'PENDING' AND "bank_transaction_ref" IS NULL AND "confirmed_by" IS NULL AND "confirmed_at" IS NULL)
        OR ("status" = 'CONFIRMED' AND "bank_transaction_ref" IS NOT NULL AND "confirmed_by" IS NOT NULL AND "confirmed_at" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "campaign_2027_donations_transfer_code_key"
    ON "campaign_2027_donations"("transfer_code");
CREATE UNIQUE INDEX "campaign_2027_donations_idempotency_hash_key"
    ON "campaign_2027_donations"("idempotency_hash");
CREATE UNIQUE INDEX "campaign_2027_donations_bank_transaction_ref_key"
    ON "campaign_2027_donations"("bank_transaction_ref");
CREATE INDEX "campaign_2027_donations_created_at_idx"
    ON "campaign_2027_donations"("created_at");
CREATE INDEX "campaign_2027_donations_status_created_at_idx"
    ON "campaign_2027_donations"("status", "created_at");

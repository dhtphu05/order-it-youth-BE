ALTER TABLE "campaign_2027_donations"
    ADD COLUMN "deleted_at" TIMESTAMPTZ,
    ADD COLUMN "deleted_by" UUID,
    DROP CONSTRAINT "campaign_2027_donations_confirmed_fields_check",
    ADD CONSTRAINT "campaign_2027_donations_confirmed_fields_check" CHECK (
        ("status" = 'PENDING' AND "bank_transaction_ref" IS NULL AND "confirmed_by" IS NULL AND "confirmed_at" IS NULL)
        OR ("status" = 'CONFIRMED' AND "confirmed_by" IS NOT NULL AND "confirmed_at" IS NOT NULL)
    ),
    ADD CONSTRAINT "campaign_2027_donations_deleted_fields_check" CHECK (
        ("deleted_at" IS NULL) = ("deleted_by" IS NULL)
    );

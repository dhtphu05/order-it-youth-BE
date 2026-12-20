ALTER TABLE "campaign_2027_donations"
    ADD COLUMN "transfer_date" DATE,
    ADD CONSTRAINT "campaign_2027_donations_transfer_date_check" CHECK (
        "transfer_date" IS NULL OR "status" = 'CONFIRMED'
    );

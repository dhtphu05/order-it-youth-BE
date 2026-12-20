ALTER TABLE "campaign_2027_donations"
    ADD COLUMN "student_email" VARCHAR(254),
    ADD CONSTRAINT "campaign_2027_donations_student_email_check" CHECK (
        "student_email" IS NULL OR "donor_type" = 'student'
    );

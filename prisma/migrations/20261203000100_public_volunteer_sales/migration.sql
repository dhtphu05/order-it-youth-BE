CREATE TABLE "sale_credentials" (
    "member_id" UUID NOT NULL,
    "code_hash" VARCHAR(64) NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "sale_credentials_pkey" PRIMARY KEY ("code_hash"),
    CONSTRAINT "sale_credentials_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "team_members"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "sale_credentials_member_id_idx" ON "sale_credentials"("member_id");
CREATE UNIQUE INDEX "sale_credentials_active_member_key" ON "sale_credentials"("member_id") WHERE "revoked_at" IS NULL;

CREATE TABLE "sale_code_attempts" (
    "key_hash" VARCHAR(64) NOT NULL,
    "window_start" TIMESTAMPTZ NOT NULL,
    "attempts" INTEGER NOT NULL,
    CONSTRAINT "sale_code_attempts_pkey" PRIMARY KEY ("key_hash")
);
CREATE INDEX "sale_code_attempts_window_start_idx" ON "sale_code_attempts"("window_start");

CREATE TABLE "public_sales" (
    "order_id" UUID NOT NULL,
    "seller_user_id" UUID,
    "seller_name" VARCHAR(120) NOT NULL,
    "team_name" VARCHAR(120) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "bank_code" VARCHAR(40) NOT NULL,
    "account_no" VARCHAR(40) NOT NULL,
    "account_name" VARCHAR(160) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "public_sales_pkey" PRIMARY KEY ("order_id"),
    CONSTRAINT "public_sales_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "public_sales_seller_user_id_fkey" FOREIGN KEY ("seller_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

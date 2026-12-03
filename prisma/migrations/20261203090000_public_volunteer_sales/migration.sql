CREATE TABLE "sale_credentials" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_member_id" UUID NOT NULL,
    "code_digest" VARCHAR(64) NOT NULL,
    "revoked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "sale_credentials_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sale_credentials_team_member_id_key" ON "sale_credentials"("team_member_id");
CREATE UNIQUE INDEX "sale_credentials_code_digest_key" ON "sale_credentials"("code_digest");
ALTER TABLE "sale_credentials" ADD CONSTRAINT "sale_credentials_team_member_id_fkey"
    FOREIGN KEY ("team_member_id") REFERENCES "team_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "orders"
    ADD COLUMN "seller_user_id" UUID,
    ADD COLUMN "seller_name_snapshot" VARCHAR(120),
    ADD COLUMN "seller_team_name_snapshot" VARCHAR(120),
    ADD COLUMN "stock_restored_at" TIMESTAMPTZ;
CREATE INDEX "idx_orders_seller" ON "orders"("seller_user_id");
ALTER TABLE "orders" ADD CONSTRAINT "orders_seller_user_id_fkey"
    FOREIGN KEY ("seller_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "idempotency_keys" ADD COLUMN "request_hash" VARCHAR(64);

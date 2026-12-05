BEGIN;

CREATE TYPE "warehouse_handover_status" AS ENUM ('WAITING', 'NEEDS_STOCK', 'HANDED_OVER');

CREATE TABLE "warehouse_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_user_id" UUID NOT NULL,
    CONSTRAINT "warehouse_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "warehouse_batch_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "batch_id" UUID NOT NULL,
    "order_id" UUID,
    "code" VARCHAR(40) NOT NULL,
    "customer_name" VARCHAR(120) NOT NULL,
    "team_name" VARCHAR(120),
    "recipient_id" UUID,
    "recipient_name" VARCHAR(120),
    "payment_status" "payment_status" NOT NULL,
    "items" JSONB NOT NULL,
    "status" "warehouse_handover_status" NOT NULL DEFAULT 'WAITING',
    "handed_over_at" TIMESTAMPTZ,
    "handed_over_by_user_id" UUID,
    "handed_over_by" VARCHAR(120),
    CONSTRAINT "warehouse_batch_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "warehouse_batch_orders_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "warehouse_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "warehouse_batch_orders_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "idx_warehouse_batches_created_at" ON "warehouse_batches"("created_at");
CREATE UNIQUE INDEX "warehouse_batch_orders_order_id_key" ON "warehouse_batch_orders"("order_id");
CREATE INDEX "idx_warehouse_batch_orders_batch_id" ON "warehouse_batch_orders"("batch_id");

COMMIT;

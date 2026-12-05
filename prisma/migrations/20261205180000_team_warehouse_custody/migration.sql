ALTER TABLE "warehouse_batches"
  ADD COLUMN "workflow_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "team_id" UUID,
  ADD COLUMN "leader_id" UUID,
  ADD COLUMN "leader_name" VARCHAR(120),
  ADD CONSTRAINT "warehouse_batches_version" CHECK (
    "workflow_version" = 1 OR (
      "workflow_version" = 2 AND "team_id" IS NOT NULL AND
      "leader_id" IS NOT NULL AND "leader_name" IS NOT NULL
    )
  );

ALTER TABLE "warehouse_batch_orders"
  ADD COLUMN "volunteer_id" UUID,
  ADD COLUMN "volunteer_name" VARCHAR(120),
  ADD COLUMN "volunteer_handed_over_at" TIMESTAMPTZ,
  ADD COLUMN "customer_handed_over_at" TIMESTAMPTZ,
  ADD COLUMN "bombed_at" TIMESTAMPTZ,
  ADD COLUMN "legacy_moved_to_batch_id" UUID;

CREATE INDEX "idx_warehouse_batches_team_leader"
  ON "warehouse_batches" ("team_id", "leader_id", "created_at");
CREATE INDEX "idx_warehouse_batch_orders_volunteer"
  ON "warehouse_batch_orders" ("volunteer_id");

CREATE TABLE "warehouse_order_lines" (
  "row_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sku" VARCHAR(60) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "team_allocated_qty" INTEGER NOT NULL DEFAULT 0,
  "central_qty" INTEGER NOT NULL DEFAULT 0,
  "leader_qty" INTEGER NOT NULL DEFAULT 0,
  "volunteer_qty" INTEGER NOT NULL DEFAULT 0,
  "customer_qty" INTEGER NOT NULL DEFAULT 0,
  "recovered_good_qty" INTEGER NOT NULL DEFAULT 0,
  "recovered_damaged_qty" INTEGER NOT NULL DEFAULT 0,
  "released_central_qty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "warehouse_order_lines_pkey" PRIMARY KEY ("row_id", "variant_id"),
  CONSTRAINT "warehouse_order_lines_row_id_fkey" FOREIGN KEY ("row_id")
    REFERENCES "warehouse_batch_orders" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "warehouse_order_lines_variant_id_fkey" FOREIGN KEY ("variant_id")
    REFERENCES "product_variants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "warehouse_order_lines_quantity" CHECK (
    "quantity" > 0 AND "team_allocated_qty" BETWEEN 0 AND "quantity"
    AND "central_qty" >= 0 AND "leader_qty" >= 0 AND "volunteer_qty" >= 0
    AND "customer_qty" >= 0 AND "recovered_good_qty" >= 0
    AND "recovered_damaged_qty" >= 0 AND "released_central_qty" >= 0
    AND "quantity" = "central_qty" + "leader_qty" + "volunteer_qty"
      + "customer_qty" + "recovered_good_qty" + "recovered_damaged_qty"
      + "released_central_qty"
  )
);

CREATE TABLE "warehouse_team_stock" (
  "team_id" UUID NOT NULL,
  "leader_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "good_qty" INTEGER NOT NULL DEFAULT 0,
  "damaged_qty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "warehouse_team_stock_pkey" PRIMARY KEY ("team_id", "leader_id", "variant_id"),
  CONSTRAINT "warehouse_team_stock_variant_id_fkey" FOREIGN KEY ("variant_id")
    REFERENCES "product_variants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "warehouse_team_stock_nonnegative" CHECK ("good_qty" >= 0 AND "damaged_qty" >= 0)
);

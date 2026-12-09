CREATE TABLE "warehouse_supply_plans" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "team_id" UUID NOT NULL,
  "leader_id" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "cutoff" TIMESTAMPTZ NOT NULL,
  "snapshot" JSONB NOT NULL,
  "closed" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "warehouse_supply_plans_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_supply_plans_team_leader"
  ON "warehouse_supply_plans" ("team_id", "leader_id", "created_at");

CREATE TABLE "warehouse_supply_lines" (
  "plan_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "sku" VARCHAR(60) NOT NULL,
  "ordered_qty" INTEGER NOT NULL,
  "received_qty" INTEGER NOT NULL DEFAULT 0,
  "accepted_qty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "warehouse_supply_lines_pkey" PRIMARY KEY ("plan_id", "variant_id"),
  CONSTRAINT "warehouse_supply_lines_plan_id_fkey" FOREIGN KEY ("plan_id")
    REFERENCES "warehouse_supply_plans" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "warehouse_supply_lines_variant_id_fkey" FOREIGN KEY ("variant_id")
    REFERENCES "product_variants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "warehouse_supply_lines_quantities" CHECK (
    "ordered_qty" > 0 AND "received_qty" BETWEEN 0 AND "ordered_qty"
    AND "accepted_qty" BETWEEN 0 AND "received_qty"
  )
);

CREATE TABLE "warehouse_volunteer_pool" (
  "team_id" UUID NOT NULL,
  "volunteer_id" UUID NOT NULL,
  "variant_id" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "warehouse_volunteer_pool_pkey" PRIMARY KEY ("team_id", "volunteer_id", "variant_id"),
  CONSTRAINT "warehouse_volunteer_pool_variant_id_fkey" FOREIGN KEY ("variant_id")
    REFERENCES "product_variants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "warehouse_volunteer_pool_nonnegative" CHECK ("quantity" >= 0)
);

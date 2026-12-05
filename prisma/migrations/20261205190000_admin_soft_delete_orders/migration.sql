ALTER TABLE "orders" ADD COLUMN "deleted_at" TIMESTAMPTZ;

CREATE INDEX "idx_orders_deleted_at" ON "orders"("deleted_at");
CREATE INDEX "idx_idem_order_code" ON "idempotency_keys"("order_code");
CREATE INDEX "idx_bank_tx_order_code" ON "bank_transactions"("matched_order_code");

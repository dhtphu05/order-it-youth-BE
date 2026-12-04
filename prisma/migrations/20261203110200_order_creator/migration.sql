-- Add attribution without inventing historical identities. The next migration
-- backfills only known trusted public sellers; anonymous orders keep NULL.
-- The immutable trigger is deliberately installed AFTER that data backfill.
ALTER TABLE "orders" ADD COLUMN "created_by_user_id" UUID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Forward rollback must first drop the later trigger/function, then the FK/column.
-- Dropping the column discards creator attribution and requires explicit review.

-- Apply only after the preceding backfill and after writers stop creating
-- SHIPPER accounts. PostgreSQL rewrites users.role while replacing its enum;
-- schedule this migration with the corresponding table lock in mind.
-- Forward rollback can re-add SHIPPER, but cannot recover merged role history.
BEGIN;
ALTER TYPE "user_role" RENAME TO "user_role_legacy";
CREATE TYPE "user_role" AS ENUM ('ADMIN', 'STAFF');
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "users" ALTER COLUMN "role" TYPE "user_role"
  USING ("role"::text::"user_role");
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'STAFF';
DROP TYPE "user_role_legacy";
COMMIT;

BEGIN;

ALTER TABLE "users" ADD COLUMN "username" VARCHAR(60);
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

COMMIT;

-- Run after role mapping/enum replacement and the nullable creator FK, but
-- before creator immutability is installed. Only seller_user_id recorded by the
-- trusted public-sale flow proves a historical creator. Never infer from an
-- existing assignee, customer, team owner, or an anonymous checkout.
-- This DML is intentionally separate from every DDL migration.
BEGIN;

UPDATE "orders" AS o
SET "created_by_user_id" = o."seller_user_id"
WHERE o."created_by_user_id" IS NULL
  AND o."seller_user_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "users" AS u WHERE u."id" = o."seller_user_id"
  );

-- Attribution above remains factual even if a seller has since left the team.
-- Creating a new task additionally requires current eligibility and an active
-- team. Both fulfillment types participate. Existing/reassigned shipments,
-- including unassigned PENDING records, are left completely unchanged.
INSERT INTO "shipments" (
  "order_id", "status", "assigned_user_id", "assigned_name", "assigned_phone",
  "created_at", "updated_at"
)
SELECT o."id", 'ASSIGNED'::"shipment_status", u."id", u."full_name", u."phone",
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "orders" AS o
JOIN "users" AS u ON u."id" = o."seller_user_id"
JOIN "teams" AS t ON t."id" = o."team_id"
WHERE o."seller_user_id" IS NOT NULL
  AND o."created_by_user_id" = o."seller_user_id"
  AND t."is_active" = TRUE
  AND u."role"::text IN ('STAFF', 'ADMIN')
  AND o."order_status"::text NOT IN ('FULFILLED', 'CANCELLED')
  AND EXISTS (
    SELECT 1 FROM "team_members" AS m
    WHERE m."team_id" = o."team_id"
      AND m."user_id" = u."id"
      AND m."role" IN ('STAFF', 'MANAGER')
  )
  AND NOT EXISTS (
    SELECT 1 FROM "shipments" AS s WHERE s."order_id" = o."id"
  )
ON CONFLICT ("order_id") DO NOTHING;

COMMIT;

-- Irreversible provenance/task backfill: never blanket-clear creators or remove
-- shipments on rollback, because later legitimate work may depend on them.

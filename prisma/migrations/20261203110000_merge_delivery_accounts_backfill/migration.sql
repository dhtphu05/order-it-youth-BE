-- Delivery is a STAFF responsibility. Only role values change; identifiers,
-- credentials, memberships and assigned shipments remain intact.
-- Irreversible semantic merge: previous SHIPPER identities cannot be inferred
-- after this backfill. Rollback requires a separate reviewed forward migration.
-- Deploy order (stop legacy SHIPPER writers first): role backfill 110000 ->
-- account enum DDL 110100 -> creator FK DDL 110200 -> historical creator/task
-- backfill 110300 -> creator immutability DDL 110400 -> new API/Prisma client.
UPDATE "users" SET "role" = 'STAFF' WHERE "role"::text = 'SHIPPER';
UPDATE "team_members" SET "role" = 'STAFF' WHERE "role" = 'SHIPPER';

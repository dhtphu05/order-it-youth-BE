import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const migrations = resolve(__dirname, '../../prisma/migrations');
const sql = (name: string) =>
  readFileSync(resolve(migrations, name, 'migration.sql'), 'utf8')
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

describe('role and creator migration safety contract (SQL only, no database)', () => {
  it('maps only legacy delivery role values without replacing identities or relationships', () => {
    const migration = sql('20261203110000_merge_delivery_accounts_backfill');
    expect(migration).toContain(
      'UPDATE "users" SET "role" = \'STAFF\' WHERE "role"::text = \'SHIPPER\'',
    );
    expect(migration).toContain(
      'UPDATE "team_members" SET "role" = \'STAFF\' WHERE "role" = \'SHIPPER\'',
    );
    expect(migration).not.toMatch(
      /DELETE|DROP|INSERT|ALTER|password|assigned_user_id|MANAGER/i,
    );
  });

  it('removes the account enum value only after the separately ordered backfill', () => {
    const migration = sql('20261203110100_remove_shipper_account_role');
    expect(migration).toContain(
      "CREATE TYPE \"user_role\" AS ENUM ('ADMIN', 'STAFF')",
    );
    expect(migration).toContain('USING ("role"::text::"user_role")');
    expect(migration).not.toMatch(/UPDATE|INSERT|DELETE/);
  });

  it('adds a nullable creator FK before historical backfill and before the immutable trigger', () => {
    const migration = sql('20261203110200_order_creator');
    expect(migration).toContain('ADD COLUMN "created_by_user_id" UUID;');
    expect(migration).toContain('REFERENCES "users"("id") ON DELETE RESTRICT');
    expect(migration).not.toMatch(
      /NOT NULL|DEFAULT|CREATE TRIGGER|CREATE FUNCTION|UPDATE "orders"/,
    );
  });

  it('attributes known historical public sellers without guessing from existing assignees', () => {
    const migration = sql('20261203110300_backfill_public_order_creators');
    expect(migration).toContain(
      'UPDATE "orders" AS o SET "created_by_user_id" = o."seller_user_id"',
    );
    expect(migration).toContain('o."created_by_user_id" IS NULL');
    expect(migration).toContain('o."seller_user_id" IS NOT NULL');
    expect(migration).toContain('u."id" = o."seller_user_id"');
    expect(migration.split('INSERT INTO')[0]).not.toContain('assigned_user_id');
    expect(migration).not.toMatch(/ALTER|CREATE|DROP|DISABLE TRIGGER/);
  });

  it('creates only missing eligible nonterminal assignments and never replaces an existing shipment', () => {
    const migration = sql('20261203110300_backfill_public_order_creators');
    expect(migration).toContain('INSERT INTO "shipments"');
    expect(migration).toContain("'ASSIGNED'");
    expect(migration).toContain('o."created_by_user_id" = o."seller_user_id"');
    expect(migration).toContain('t."is_active" = TRUE');
    expect(migration).toContain("u.\"role\"::text IN ('STAFF', 'ADMIN')");
    expect(migration).toContain(
      "o.\"order_status\"::text NOT IN ('FULFILLED', 'CANCELLED')",
    );
    expect(migration).toContain('m."team_id" = o."team_id"');
    expect(migration).toContain('m."user_id" = u."id"');
    expect(migration).toContain("m.\"role\" IN ('STAFF', 'MANAGER')");
    expect(migration).toContain(
      'NOT EXISTS ( SELECT 1 FROM "shipments" AS s WHERE s."order_id" = o."id" )',
    );
    expect(migration).toContain('ON CONFLICT ("order_id") DO NOTHING');
    expect(migration).not.toMatch(
      /UPDATE "shipments"|DELETE|DO UPDATE|fulfillment_type/,
    );
  });

  it('locks creator attribution only after the approved historical backfill', () => {
    const migration = sql('20261203110400_lock_order_creator');
    expect(migration).toContain(
      'NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id"',
    );
    expect(migration).toContain("RAISE EXCEPTION 'ORDER_CREATOR_IMMUTABLE'");
    expect(migration).toContain(
      'BEFORE UPDATE OF "created_by_user_id" ON "orders"',
    );
    expect(migration).not.toMatch(
      /UPDATE "orders" SET|INSERT INTO|DELETE FROM/,
    );
  });
});

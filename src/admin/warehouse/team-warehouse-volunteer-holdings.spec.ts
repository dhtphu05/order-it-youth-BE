import type { Prisma } from '@prisma/client';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';

const teamId = 'team-1';
const volunteerId = 'volunteer-1';
const breadId = 'b3a9ec5e-8f80-4aed-953c-6a28b84e7524';
const ringsId = '5bb30e21-44d3-4365-a608-a6093cc379a9';
const ribbonsId = 'e32d0329-b19a-4f0d-8f4d-6abf70ea78b5';

function dbWith({
  held = [],
  delivered = [],
  catalog = [],
  pool = [],
}: {
  held?: unknown[];
  delivered?: unknown[];
  catalog?: unknown[];
  pool?: unknown[];
} = {}) {
  const db = {
    warehouse_order_lines: { findMany: jest.fn().mockResolvedValue(held) },
    orders: { findMany: jest.fn().mockResolvedValue(delivered) },
    product_variants: { findMany: jest.fn().mockResolvedValue(catalog) },
    warehouse_volunteer_pool: { findMany: jest.fn().mockResolvedValue(pool) },
  };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}

const item = (variant_id: string, quantity: number) => ({
  variant_id,
  quantity,
  combo_id: null,
  title_snapshot: 'Món trong đơn',
  component_snapshot: null,
});

describe('readVolunteerHoldings', () => {
  it('adds pooled receipts once and deducts an unbatched delivery from the same SKU', async () => {
    const { tx } = dbWith({
      pool: [{ variant_id: breadId, quantity: 5, variant: { product: { name: 'Bánh mì' } } }],
      delivered: [{ code: 'OUTSIDE', items: [item(breadId, 3)], warehouse_batch_order: null }],
    });
    expect(await readVolunteerHoldings(tx, teamId, volunteerId)).toMatchObject({
      items: [{ variantId: breadId, balance: 2 }],
      heldQuantity: 2,
      deficitQuantity: 0,
    });
  });

  it('scopes stock and unsettled deliveries to the TNV, and excludes recorded handovers', async () => {
    const { db, tx } = dbWith();
    await expect(
      readVolunteerHoldings(tx, teamId, volunteerId),
    ).resolves.toEqual({
      items: [],
      heldQuantity: 0,
      deficitQuantity: 0,
    });

    expect(db.warehouse_order_lines.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          volunteer_qty: { gt: 0 },
          row: {
            volunteer_id: volunteerId,
            volunteer_handed_over_at: { not: null },
            batch: { workflow_version: 2, team_id: teamId },
          },
        },
      }),
    );
    const filter = db.orders.findMany.mock.calls[0][0].where;
    expect(filter).toMatchObject({
      team_id: teamId,
      order_status: 'FULFILLED',
      deleted_at: null,
      stock_restored_at: null,
      shipment: { is: { assigned_user_id: volunteerId, status: 'DELIVERED' } },
      NOT: {
        OR: [
          {
            warehouse_batch_order: {
              is: {
                volunteer_id: volunteerId,
                volunteer_handed_over_at: { not: null },
                batch: { workflow_version: 2, team_id: teamId },
              },
            },
          },
          {
            warehouse_batch_order: {
              is: {
                recipient_id: volunteerId,
                status: 'HANDED_OVER',
                handed_over_at: { not: null },
                batch: { workflow_version: 1 },
              },
            },
          },
          {
            warehouse_batch_order: {
              is: {
                status: 'HANDED_OVER',
                handed_over_at: null,
                batch: { workflow_version: 2, team_id: teamId },
                lines: { some: { customer_qty: { gt: 0 } } },
              },
            },
          },
        ],
      },
    });
    expect(filter).not.toHaveProperty('payment_status');
    expect(db.product_variants.findMany).not.toHaveBeenCalled();
  });

  it('shows historical deficits independently per item and reconciles with current volunteer stock', async () => {
    const { tx } = dbWith({
      held: [
        { variant_id: breadId, name: 'Bánh mì', volunteer_qty: 2 },
        { variant_id: ringsId, name: 'Móc khóa', volunteer_qty: 3 },
      ],
      delivered: [
        {
          code: 'OLD1',
          items: [item(breadId, 2), item(breadId, 1)],
          warehouse_batch_order: null,
        },
        {
          code: 'OLD2',
          items: [item(ribbonsId, 1)],
          warehouse_batch_order: null,
        },
        {
          code: 'OLD3',
          items: [item(ringsId, 1)],
          warehouse_batch_order: null,
        },
      ],
      catalog: [
        {
          id: breadId,
          sku: 'bread',
          option1: null,
          option2: null,
          product: { name: 'Bánh mì' },
        },
        {
          id: ribbonsId,
          sku: 'ribbon',
          option1: null,
          option2: null,
          product: { name: 'Dây đeo thẻ' },
        },
        {
          id: ringsId,
          sku: 'ring',
          option1: null,
          option2: null,
          product: { name: 'Móc khóa' },
        },
      ],
    });

    expect(await readVolunteerHoldings(tx, teamId, volunteerId)).toEqual({
      items: [
        {
          key: `variant:${breadId}`,
          variantId: breadId,
          name: 'Bánh mì',
          balance: -1,
          pendingOrders: [{ code: 'OLD1', quantity: 3 }],
        },
        {
          key: `variant:${ribbonsId}`,
          variantId: ribbonsId,
          name: 'Dây đeo thẻ',
          balance: -1,
          pendingOrders: [{ code: 'OLD2', quantity: 1 }],
        },
        {
          key: `variant:${ringsId}`,
          variantId: ringsId,
          name: 'Móc khóa',
          balance: 2,
          pendingOrders: [{ code: 'OLD3', quantity: 1 }],
        },
      ],
      heldQuantity: 2,
      deficitQuantity: 2,
    });
  });

  it('uses the batched lines once, expands unbatched combos and keeps a balanced reconciliation row', async () => {
    const { db, tx } = dbWith({
      held: [{ variant_id: breadId, volunteer_qty: 5, name: 'Bánh mì' }],
      delivered: [
        {
          code: 'BATCHED',
          items: [item(breadId, 31)],
          warehouse_batch_order: {
            batch: { workflow_version: 2 },
            lines: [{ variant_id: breadId, name: 'Bánh mì', quantity: 1 }],
          },
        },
        {
          code: 'OLD-COMBO',
          items: [
            {
              variant_id: null,
              combo_id: 'legacy-combo',
              quantity: 2,
              title_snapshot: 'Combo cũ',
              component_snapshot: [{ variant_id: breadId, quantity: 2 }],
            },
          ],
          warehouse_batch_order: null,
        },
      ],
      catalog: [
        {
          id: breadId,
          sku: 'bread',
          option1: null,
          option2: null,
          product: { name: 'Bánh mì' },
        },
      ],
    });

    expect(await readVolunteerHoldings(tx, teamId, volunteerId)).toEqual({
      items: [
        {
          key: `variant:${breadId}`,
          variantId: breadId,
          name: 'Bánh mì',
          balance: 0,
          pendingOrders: [
            { code: 'BATCHED', quantity: 1 },
            { code: 'OLD-COMBO', quantity: 4 },
          ],
        },
      ],
      heldQuantity: 0,
      deficitQuantity: 0,
    });
    expect(db.product_variants.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [breadId] } },
      }),
    );
  });
});

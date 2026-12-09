import type { Prisma } from '@prisma/client';
import { readSupplyPreview } from './warehouse-supply-preview';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';

jest.mock('./team-warehouse-volunteer-holdings');

const cutoff = '2026-12-09T07:00:00.000Z';
const bread = 'b3a9ec5e-8f80-4aed-953c-6a28b84e7524';
const args = { teamId: 'team', leaderId: 'leader', cutoff };
const catalog = { id: bread, sku: 'bread', option1: null, option2: null, product: { name: 'Bánh mì' } };
const item = (quantity: number) => ({ variant_id: bread, combo_id: null, title_snapshot: 'Bánh mì', quantity, component_snapshot: null });
const order = (code: string, quantity: number, holder: string) => ({
  code, seller_user_id: null, shipment: { assigned_user_id: holder },
  items: [item(quantity)], warehouse_batch_order: null,
});

it('uses a cumulative cutoff and subtracts only stock that covers the selected orders', async () => {
  const legacy = {
    ...order('LEGACY', 3, 'lan'),
    warehouse_batch_order: {
      batch: { workflow_version: 2, team_id: args.teamId },
      lines: [{ variant_id: bread, quantity: 3, leader_qty: 2, central_qty: 1 }],
    },
  };
  const db = {
    orders: { findMany: jest.fn().mockResolvedValue([order('A', 5, 'lan'), order('B', 4, 'binh'), legacy]) },
    product_variants: { findMany: jest.fn().mockResolvedValue([catalog]) },
    team_members: { findMany: jest.fn().mockResolvedValue([
      { user_id: 'lan', role: 'STAFF' }, { user_id: 'binh', role: 'STAFF' }, { user_id: 'leader', role: 'MANAGER' },
    ]) },
    warehouse_team_stock: { findMany: jest.fn().mockResolvedValue([{ variant_id: bread, good_qty: 1 }]) },
    warehouse_supply_lines: { findMany: jest.fn().mockResolvedValue([
      { variant_id: bread, ordered_qty: 3, received_qty: 1, accepted_qty: 1, plan: { closed: false } },
      { variant_id: bread, ordered_qty: 5, received_qty: 1, accepted_qty: 0, plan: { closed: true } },
    ]) },
  };
  jest.mocked(readVolunteerHoldings).mockImplementation(async (_db, _team, volunteer) => ({
    items: [{ key: `variant:${bread}`, variantId: bread, name: 'Bánh mì', balance: volunteer === 'lan' ? -3 : 6, pendingOrders: [] }],
    heldQuantity: 0, deficitQuantity: 0,
  }));
  expect(await readSupplyPreview(db as unknown as Prisma.TransactionClient, args)).toMatchObject({
    orderCount: 3, orderCodes: ['A', 'B', 'LEGACY'], cutoff,
    lines: [{ variantId: bread, demand: 12, legacyCovered: 3, volunteerHeld: 4, teamAvailable: 1, incoming: 3, required: 1 }],
    reconciliation: [{ variantId: bread, name: 'Bánh mì', quantity: 3 }],
  });
  expect(db.orders.findMany.mock.calls[0][0].where).toMatchObject({
    team_id: args.teamId,
    created_at: { lte: new Date(cutoff) },
    order_status: { notIn: ['CANCELLED', 'FULFILLED'] },
  });
  expect(db.orders.findMany.mock.calls[0][0].where.created_at).not.toHaveProperty('gte');
  expect(db.warehouse_team_stock.findMany.mock.calls[0][0].where).toMatchObject({ leader_id: { in: ['leader'] } });
  expect(db.warehouse_supply_lines.findMany.mock.calls[0][0].where).toMatchObject({ plan: { leader_id: { in: ['leader'] } } });
});

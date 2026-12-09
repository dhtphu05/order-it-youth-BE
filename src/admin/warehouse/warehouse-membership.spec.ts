import type { Prisma } from '@prisma/client';
import { assertNoWarehouseHoldings } from './warehouse-membership';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';

jest.mock('./team-warehouse-volunteer-holdings');

const teamId = 'team';
const userId = 'user';
const readHoldings = jest.mocked(readVolunteerHoldings);

function database() {
  const received_qty = Symbol('received_qty');
  const accepted_qty = Symbol('accepted_qty');
  const delegates = {
    warehouse_batch_orders: { findFirst: jest.fn().mockResolvedValue(null) },
    warehouse_team_stock: { findFirst: jest.fn().mockResolvedValue(null) },
    warehouse_supply_lines: {
      fields: { received_qty, accepted_qty },
      findFirst: jest.fn().mockResolvedValue(null),
    },
    warehouse_volunteer_pool: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return {
    ...delegates,
    tx: delegates as unknown as Prisma.TransactionClient,
    received_qty,
    accepted_qty,
  };
}

const openHoldings = {
  response: expect.objectContaining({ error_code: 'WAREHOUSE_HOLDINGS_OPEN' }),
};

describe('warehouse membership changes', () => {
  beforeEach(() => {
    readHoldings.mockReset();
  });

  it('blocks a leader role change while an ordered or received quantity is still open', async () => {
    const db = database();
    db.warehouse_supply_lines.findFirst.mockResolvedValue({ plan_id: 'plan' });

    await expect(assertNoWarehouseHoldings(db.tx, {
      teamId, userId, leaderOnly: true,
    })).rejects.toMatchObject(openHoldings);
    expect(db.warehouse_supply_lines.findFirst).toHaveBeenCalledWith({
      where: {
        plan: { team_id: teamId, leader_id: userId },
        OR: [
          { plan: { closed: false }, ordered_qty: { gt: db.received_qty } },
          { received_qty: { gt: db.accepted_qty } },
        ],
      },
      select: { plan_id: true },
    });
  });

  it('blocks removing a volunteer who still physically holds pooled stock', async () => {
    const db = database();
    db.warehouse_volunteer_pool.findMany.mockResolvedValue([
      { team_id: teamId, volunteer_id: userId },
    ]);
    readHoldings.mockResolvedValue({ items: [], heldQuantity: 3, deficitQuantity: 0 });

    await expect(assertNoWarehouseHoldings(db.tx, {
      teamId, userId,
    })).rejects.toMatchObject(openHoldings);
    expect(readHoldings).toHaveBeenCalledWith(db.tx, teamId, userId);
  });

  it('allows removal once deliveries cover the pooled handovers', async () => {
    const db = database();
    db.warehouse_volunteer_pool.findMany.mockResolvedValue([
      { team_id: teamId, volunteer_id: userId },
    ]);
    readHoldings.mockResolvedValue({ items: [], heldQuantity: 0, deficitQuantity: 0 });

    await expect(assertNoWarehouseHoldings(db.tx, { userId })).resolves.toBeUndefined();
    expect(db.warehouse_volunteer_pool.findMany).toHaveBeenCalledWith({
      where: { team_id: undefined, volunteer_id: userId, quantity: { gt: 0 } },
      distinct: ['team_id', 'volunteer_id'],
      select: { team_id: true, volunteer_id: true },
    });
  });

  it('checks every owner when deactivating an entire team', async () => {
    const db = database();
    db.warehouse_volunteer_pool.findMany.mockResolvedValue([
      { team_id: teamId, volunteer_id: 'other' },
    ]);
    readHoldings.mockResolvedValue({ items: [], heldQuantity: 1, deficitQuantity: 0 });

    await expect(assertNoWarehouseHoldings(db.tx, { teamId })).rejects.toMatchObject(openHoldings);
    expect(db.warehouse_supply_lines.findFirst.mock.calls[0][0].where.plan)
      .toEqual({ team_id: teamId, leader_id: undefined });
    expect(readHoldings).toHaveBeenCalledWith(db.tx, teamId, 'other');
  });

  it('preserves pooled holdings when demoting a leader who stays on the team', async () => {
    const db = database();

    await expect(assertNoWarehouseHoldings(db.tx, {
      teamId, userId, leaderOnly: true,
    })).resolves.toBeUndefined();
    expect(db.warehouse_volunteer_pool.findMany).not.toHaveBeenCalled();
    expect(readHoldings).not.toHaveBeenCalled();
  });
});

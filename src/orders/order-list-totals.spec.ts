import type { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { PrismaService } from '../prisma/prisma.service';
import { TeamOrdersService } from '../team/team-orders.service';
import { TeamShipmentsService } from '../team/team-shipments.service';
import { TeamWarehouseReadService } from '../admin/warehouse/team-warehouse-read.service';
import { AdminOrdersService } from '../admin/orders/admin-orders.service';
import { OrdersService } from './orders.service';

const teamId = 'd4077bb4-f589-4018-8e15-fef185097921';
const userId = '70186822-3c1f-44be-a540-2a4ef145a3d5';
const context = { teamIds: [teamId], rolesByTeam: { [teamId]: 'STAFF' as const } };

function setup() {
  const store = () => ({
    count: jest.fn().mockResolvedValue(7),
    aggregate: jest.fn().mockResolvedValue({ _count: 7, _sum: { grand_total_vnd: 1_234_567 } }),
    findMany: jest.fn().mockResolvedValue([]),
  });
  const prisma = {
    orders: store(), shipments: store(), warehouse_batch_orders: store(),
    product_variants: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((operations) => Promise.all(operations)),
  };
  const db = prisma as unknown as PrismaService;
  return {
    prisma, team: new TeamOrdersService(db), shipment: new TeamShipmentsService(db),
    admin: new AdminOrdersService(db, {} as OrdersService), warehouse: new TeamWarehouseReadService(db),
  };
}

type Setup = ReturnType<typeof setup>;
type TotalsQuery = Partial<PaginationQueryDto> & { q?: string; paymentMethod?: 'CASH' | 'TRANSFER' };
const firstPage: PaginationQueryDto = { page: 1, limit: 20 };
const lists = [
  { name: 'team', model: 'orders', relation: null, run: (s: Setup, q: TotalsQuery) => s.team.listOrdersForTeams([teamId], q) },
  { name: 'admin', model: 'orders', relation: null, run: (s: Setup, q: TotalsQuery) => s.admin.list({ ...firstPage, ...q, visibility: 'deleted' }) },
  { name: 'unassigned', model: 'orders', relation: null, run: (s: Setup, q: TotalsQuery) => s.shipment.listUnassignedOrdersForTeams([teamId], q) },
  { name: 'assigned', model: 'shipments', relation: 'shipment', run: (s: Setup, q: TotalsQuery) => s.shipment.listMyShipments(userId, { ...q, status: 'ASSIGNED' }, context) },
  { name: 'mine', model: 'orders', relation: null, run: (s: Setup, q: TotalsQuery) => s.warehouse.mine({ ...firstPage, ...q, teamId, focus: 'PAYMENT' }, userId) },
  { name: 'leader', model: 'warehouse_batch_orders', relation: 'warehouse_batch_order', run: (s: Setup, q: TotalsQuery) => s.warehouse.orders({ ...firstPage, ...q, teamId, volunteerId: userId, phase: 'AT_LEADER' }, userId) },
] as const;

describe.each(lists)('$name filtered order totals', (list) => {
  it.each(['CASH', 'TRANSFER', undefined] as const)('summarizes the entire %s result with the exact authorized page predicate', async (paymentMethod) => {
    const s = setup();
    const result = await list.run(s, { page: 4, limit: 1, q: 'abc', paymentMethod });
    expect(result).toMatchObject({ total: 7, totalAmountVnd: 1_234_567, data: [] });
    const page = s.prisma[list.model].findMany.mock.calls[0][0];
    const where = list.relation ? { [list.relation]: { is: page.where } } : page.where;
    expect(s.prisma.orders.aggregate).toHaveBeenCalledWith({ where, _count: true, _sum: { grand_total_vnd: true } });
    expect(page).toMatchObject({ skip: 3, take: 1 });
    expect(s.prisma.orders.aggregate.mock.calls[0][0]).not.toHaveProperty('skip');
    expect(s.prisma.$transaction).toHaveBeenCalledWith(expect.any(Array), { isolationLevel: 'RepeatableRead' });
    if (paymentMethod) {
      const condition = paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] };
      const orderWhere = list.model === 'shipments' ? page.where.order : page.where;
      if (list.model === 'warehouse_batch_orders') expect(orderWhere.AND).toEqual(expect.arrayContaining([{ order: { payment_method: condition } }]));
      else expect(orderWhere).toMatchObject({ payment_method: condition });
    }
  });

  it('returns zero money for an empty result, never a null database sum', async () => {
    const s = setup();
    s.prisma.orders.aggregate.mockResolvedValue({ _count: 0, _sum: { grand_total_vnd: null } });
    s.prisma.warehouse_batch_orders.count.mockResolvedValue(0);
    s.prisma.shipments.count.mockResolvedValue(0);
    s.prisma.orders.count.mockResolvedValue(0);
    await expect(list.run(s, {})).resolves.toMatchObject({ total: 0, totalAmountVnd: 0 });
  });
});

describe('summary boundaries and incomplete legacy money', () => {
  it('does not read totals outside an empty staff team scope', async () => {
    const s = setup();
    await expect(s.team.listOrdersForTeams([], {})).resolves.toMatchObject({ total: 0, totalAmountVnd: 0 });
    await expect(s.shipment.listUnassignedOrdersForTeams([], {})).resolves.toMatchObject({ total: 0, totalAmountVnd: 0 });
    expect(s.prisma.orders.aggregate).not.toHaveBeenCalled();
    expect(s.prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it('does not mislabel a partial linked-order sum as the total for legacy warehouse rows', async () => {
    const s = setup();
    s.prisma.warehouse_batch_orders.count.mockResolvedValue(8);
    await expect(s.warehouse.orders({ ...firstPage, teamId }, userId)).resolves.toMatchObject({ total: 8, totalAmountVnd: null });
  });

  it('preserves totals when only pagination changes', async () => {
    const s = setup();
    const first = await s.admin.list({ page: 1, limit: 1, paymentMethod: 'CASH' });
    const last = await s.admin.list({ page: 7, limit: 1, paymentMethod: 'CASH' });
    expect(first).toMatchObject({ total: 7, totalAmountVnd: 1_234_567 });
    expect(last).toMatchObject({ total: 7, totalAmountVnd: 1_234_567 });
    expect(s.prisma.orders.aggregate.mock.calls[0][0]).toEqual(s.prisma.orders.aggregate.mock.calls[1][0]);
  });
});

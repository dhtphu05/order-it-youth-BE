import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TeamOrdersService } from '../team/team-orders.service';
import { TeamShipmentsService } from '../team/team-shipments.service';
import { TeamOrderListQueryDto } from '../team/dto/team-order-list-query.dto';
import { TeamMyShipmentsQueryDto, TeamUnassignedShipmentsQueryDto } from '../team/dto/team-shipments.dto';
import { AdminOrdersService } from '../admin/orders/admin-orders.service';
import { OrdersService } from './orders.service';
import { AdminOrderListQueryDto } from '../admin/orders/dto/admin-order.dto';
import { TeamWarehouseMineQueryDto, TeamWarehouseOrdersQueryDto } from '../admin/warehouse/team-warehouse-dto';
import { TeamWarehouseReadService } from '../admin/warehouse/team-warehouse-read.service';

const teamId = 'd4077bb4-f589-4018-8e15-fef185097921';
const actorId = '70186822-3c1f-44be-a540-2a4ef145a3d5';
const methods = [
  ['CASH', 'CASH'],
  ['TRANSFER', { in: ['VIETQR', 'MANUAL_TRANSFER'] }],
] as const;
const queryTypes = [
  TeamOrderListQueryDto,
  TeamMyShipmentsQueryDto,
  TeamUnassignedShipmentsQueryDto,
  AdminOrderListQueryDto,
  TeamWarehouseMineQueryDto,
  TeamWarehouseOrdersQueryDto,
];

function store() {
  return { count: jest.fn().mockResolvedValue(0), aggregate: jest.fn().mockResolvedValue({ _count: 0, _sum: { grand_total_vnd: null } }), findMany: jest.fn().mockResolvedValue([]) };
}

function setup() {
  const prisma = {
    orders: store(),
    shipments: store(),
    warehouse_batch_orders: store(),
    warehouse_order_lines: { fields: { quantity: Symbol('line quantity') } },
    product_variants: store(),
    $transaction: jest.fn((operations) => Promise.all(operations)),
  };
  return {
    prisma,
    team: new TeamOrdersService(prisma as unknown as PrismaService),
    shipments: new TeamShipmentsService(prisma as unknown as PrismaService),
    admin: new AdminOrdersService(prisma as unknown as PrismaService, {} as OrdersService),
    warehouse: new TeamWarehouseReadService(prisma as unknown as PrismaService),
  };
}

function sameWhere(prisma: ReturnType<typeof setup>['prisma'], modelName: 'orders' | 'shipments' | 'warehouse_batch_orders') {
  const model = prisma[modelName];
  const where = model.findMany.mock.calls[0][0].where;
  const aggregateWhere = modelName === 'orders' ? where : { [modelName === 'shipments' ? 'shipment' : 'warehouse_batch_order']: { is: where } };
  expect(prisma.orders.aggregate).toHaveBeenCalledWith({ where: aggregateWhere, _count: true, _sum: { grand_total_vnd: true } });
  if (modelName === 'warehouse_batch_orders') expect(model.count).toHaveBeenCalledWith({ where });
  expect(model.findMany.mock.calls[0][0]).toMatchObject({ skip: 20, take: 10 });
  return where;
}

describe.each(queryTypes)('%p payment preference validation', (QueryDto) => {
  it.each(['CASH', 'TRANSFER', undefined])('accepts optional supported filter %s', (paymentMethod) => {
    const query = plainToInstance(QueryDto as new () => object, { teamId, paymentMethod });
    expect(validateSync(query)).toEqual([]);
  });

  it.each(['cash', 'VIETQR', 'MANUAL_TRANSFER', 'SUCCESS', '', ['CASH']])('rejects unsupported filter %p', (paymentMethod) => {
    const query = plainToInstance(QueryDto as new () => object, { teamId, paymentMethod });
    expect(validateSync(query)).toEqual(expect.arrayContaining([
      expect.objectContaining({ property: 'paymentMethod' }),
    ]));
  });
});

describe.each(methods)('server-side %s payment preference filter', (paymentMethod, condition) => {
  const page = { page: 3, limit: 10, q: 'abc', paymentMethod };

  it('filters team order count and page within membership, search and payment status', async () => {
    const { prisma, team } = setup();
    await team.listOrdersForTeams([teamId], Object.assign(new TeamOrderListQueryDto(), page, { paymentStatus: 'SUCCESS' }));
    expect(sameWhere(prisma, 'orders')).toMatchObject({
      team_id: { in: [teamId] }, deleted_at: null, payment_status: 'SUCCESS', payment_method: condition,
      OR: expect.arrayContaining([{ full_name: { contains: 'abc', mode: 'insensitive' } }]),
    });
  });

  it('filters admin count and page while retaining archived visibility and existing filters', async () => {
    const { prisma, admin } = setup();
    await admin.list(Object.assign(new AdminOrderListQueryDto(), page, { visibility: 'deleted', paymentStatus: 'PENDING', fulfillmentType: 'DELIVERY' }));
    expect(sameWhere(prisma, 'orders')).toMatchObject({
      deleted_at: { not: null }, payment_method: condition, payment_status: 'PENDING', fulfillment_type: 'DELIVERY',
      OR: expect.arrayContaining([{ email: { contains: 'abc', mode: 'insensitive' } }]),
    });
  });

  it('filters assigned shipment orders without widening the current assignee or team scope', async () => {
    const { prisma, shipments } = setup();
    await shipments.listMyShipments(actorId, Object.assign(new TeamMyShipmentsQueryDto(), page, { status: 'ASSIGNED' }), { teamIds: [teamId], rolesByTeam: { [teamId]: 'STAFF' } });
    expect(sameWhere(prisma, 'shipments')).toMatchObject({
      assigned_user_id: actorId, status: 'ASSIGNED',
      order: { team_id: { in: [teamId] }, deleted_at: null, payment_method: condition, OR: expect.any(Array), NOT: expect.any(Object) },
    });
  });

  it('filters unassigned count and page while preserving the assignment OR and search AND', async () => {
    const { prisma, shipments } = setup();
    await shipments.listUnassignedOrdersForTeams([teamId], Object.assign(new TeamUnassignedShipmentsQueryDto(), page));
    expect(sameWhere(prisma, 'orders')).toMatchObject({
      team_id: { in: [teamId] }, deleted_at: null, payment_method: condition,
      order_status: { notIn: ['FULFILLED', 'CANCELLED'] },
      OR: [{ shipment: { is: null } }, { shipment: { assigned_user_id: null, status: 'PENDING' } }],
      AND: [{ OR: expect.any(Array) }], NOT: expect.any(Object),
    });
  });

  it.each(['ALL', 'PAYMENT', 'DELIVERY'])('filters my warehouse orders in %s focus within the order scope', async (focus) => {
    const { prisma, warehouse } = setup();
    await warehouse.mine(Object.assign(new TeamWarehouseMineQueryDto(), page, { teamId, focus }), actorId);
    const where = sameWhere(prisma, 'orders');
    expect(where).toMatchObject({ team_id: teamId, deleted_at: null, payment_method: condition });
    expect(where.AND[1]).toMatchObject({ OR: expect.any(Array) });
    if (focus === 'ALL') expect(where.AND[0].OR).toEqual(expect.arrayContaining([{ seller_user_id: actorId }]));
    if (focus === 'PAYMENT') expect(where.AND[0]).toMatchObject({ payment_status: 'PENDING', OR: expect.arrayContaining([{ seller_user_id: actorId }]) });
    if (focus === 'DELIVERY') expect(where.AND[0]).toMatchObject({
      shipment: { assigned_user_id: actorId },
      OR: expect.arrayContaining([{ seller_user_id: { not: null } }]),
    });
  });

  it('filters leader warehouse orders through their linked order while keeping leader, volunteer and phase constraints', async () => {
    const { prisma, warehouse } = setup();
    await warehouse.orders(Object.assign(new TeamWarehouseOrdersQueryDto(), page, { teamId, volunteerId: actorId, phase: 'AT_LEADER' }), 'leader-id');
    const where = sameWhere(prisma, 'warehouse_batch_orders');
    expect(where).toMatchObject({
      batch: { team_id: teamId, leader_id: 'leader-id' }, volunteer_id: actorId,
      AND: expect.arrayContaining([{ order: { payment_method: condition } }]),
    });
    expect(where.AND).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'HANDED_OVER' }), expect.objectContaining({ OR: expect.any(Array) })]));
  });
});

describe('unfiltered lists remain compatible', () => {
  it('omits payment constraints on old clients and does not read an empty staff scope', async () => {
    const { prisma, team } = setup();
    await team.listOrdersForTeams([], {});
    expect(prisma.orders.aggregate).not.toHaveBeenCalled();
    await team.listOrdersForTeams([teamId], {});
    expect(prisma.orders.findMany.mock.calls[0][0].where).not.toHaveProperty('payment_method');
  });

  it('keeps legacy warehouse rows visible without a payment method filter', async () => {
    const { prisma, warehouse } = setup();
    await warehouse.orders({ teamId, page: 1, limit: 10 }, 'leader-id');
    expect(prisma.warehouse_batch_orders.findMany.mock.calls[0][0].where.AND).toEqual([{}, {}]);
  });
});

describe('Excel export filters', () => {
  it.each([
    { visibility: 'active', deliveryStatus: 'DELIVERED' },
    { visibility: 'deleted' },
  ] as const)('exports every admin match for $visibility without pagination', async filters => {
    const { prisma, admin } = setup();
    const query = Object.assign(new AdminOrderListQueryDto(), filters, {
      q: 'ABC', paymentMethod: 'CASH', page: 2, limit: 10,
    });
    prisma.orders.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{
      code: 'ABC123',
      full_name: 'Khách thử',
      phone: '0900000000',
      created_at: new Date('2026-01-01T00:00:00Z'),
      deleted_at: filters.visibility === 'deleted' ? new Date('2026-01-01T01:00:00Z') : null,
      grand_total_vnd: 120000,
      payment_method: 'CASH',
      payment_status: 'SUCCESS',
      order_status: 'FULFILLED',
      fulfillment_type: 'DELIVERY',
      items: [{ title_snapshot: 'Bánh', quantity: 2 }],
      shipment: { status: 'DELIVERED' },
    }]);

    await admin.list(query);
    const file = await admin.exportOrders(query);
    const calls = prisma.orders.findMany.mock.calls as [Prisma.ordersFindManyArgs][];
    expect(calls).toHaveLength(2);
    const [[list], [exported]] = calls;
    expect(exported.where).toEqual(list.where);
    expect(exported.orderBy).toEqual(list.orderBy);
    expect(exported).not.toHaveProperty('skip');
    expect(exported).not.toHaveProperty('take');
    expect(exported.select?.phone).toBe(true);
    expect(file.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  });
});

describe('completed delivery with other order filters', () => {
  it.each([AdminOrderListQueryDto, TeamOrderListQueryDto])('keeps search, payment, totals and existing scope for %p', async (QueryDto) => {
    const { prisma, admin, team } = setup();
    const query = plainToInstance(QueryDto, {
      deliveryStatus: 'DELIVERED', q: 'abc', paymentStatus: 'PENDING', page: 3, limit: 10,
    });
    expect(validateSync(query)).toEqual([]);
    if (query instanceof AdminOrderListQueryDto) await admin.list(query);
    else await team.listOrdersForTeams([teamId], query);

    const where = sameWhere(prisma, 'orders') as Prisma.ordersWhereInput;
    expect(where).toMatchObject({
      deleted_at: null,
      ...(query instanceof TeamOrderListQueryDto && { team_id: { in: [teamId] } }),
      payment_status: 'PENDING',
    });
    expect(where.OR).toContainEqual({
      code: { contains: 'abc', mode: 'insensitive' },
    });
    expect(where).toHaveProperty(
      'AND.0',
      expect.objectContaining({
        order_status: { not: 'CANCELLED' },
        warehouse_batch_order: { isNot: { bombed_at: { not: null } } },
      }),
    );
    expect(where).toHaveProperty(
      'AND.0.OR',
      expect.arrayContaining([{ shipment: { status: 'DELIVERED' } }]),
    );
  });
});

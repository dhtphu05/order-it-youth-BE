import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';
import { OrderPreparationService } from './order-preparation.service';

const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const userId = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const variantA = '70186822-3c1f-44be-a540-2a4ef145a3d5';
const variantB = '80186822-3c1f-44be-a540-2a4ef145a3d5';
const comboId = '90186822-3c1f-44be-a540-2a4ef145a3d5';
const orderId = '5d8f1b81-3ce1-453c-b1c5-bf831933ec93';
const otherId = '6d8f1b81-3ce1-453c-b1c5-bf831933ec93';

function row(id = orderId) {
  return {
    id,
    code: `ORD-${id.slice(0, 3)}`,
    full_name: 'Khách An',
    seller_name_snapshot: 'TNV An lúc bán',
    seller: { full_name: 'TNV hiện tại' },
    created_by: { full_name: 'Người tạo' },
    created_at: new Date('2026-12-06T01:00:00Z'),
    order_status: 'CREATED',
    payment_status: 'PENDING',
    payment_method: 'CASH',
    grand_total_vnd: 45000,
    warehouse_batch_order: null,
    items: [
      {
        variant_id: variantA,
        combo_id: null,
        title_snapshot: 'Món A',
        quantity: 3,
        component_snapshot: null,
      },
    ],
  };
}

describe('team order preparation reads', () => {
  const prisma = {
    orders: {
      count: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    product_variants: { findMany: jest.fn() },
    combos: { findMany: jest.fn() },
  };
  const access = { requireMembership: jest.fn() };
  let service: OrderPreparationService;

  beforeEach(() => {
    jest.resetAllMocks();
    access.requireMembership.mockResolvedValue(undefined);
    prisma.orders.count.mockResolvedValue(1);
    prisma.orders.findMany.mockResolvedValue([row()]);
    prisma.product_variants.findMany.mockResolvedValue([
      {
        id: variantA,
        sku: 'A',
        option1: null,
        option2: null,
        product: { name: 'Món A' },
      },
      {
        id: variantB,
        sku: 'B',
        option1: 'Cay',
        option2: null,
        product: { name: 'Món B' },
      },
    ]);
    service = new OrderPreparationService(
      prisma as unknown as PrismaService,
      access as unknown as TeamWarehouseReadService,
    );
  });

  afterEach(() => {
    expect(prisma.orders.update).not.toHaveBeenCalled();
    expect(prisma.orders.create).not.toHaveBeenCalled();
    expect(prisma.combos.findMany).not.toHaveBeenCalled();
  });

  it('requires a manager membership before querying any orders or products', async () => {
    access.requireMembership.mockRejectedValue(new ForbiddenException());
    await expect(
      service.orders(userId, { teamId, page: 1, limit: 15 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(access.requireMembership).toHaveBeenCalledWith(userId, teamId, true);
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
    expect(prisma.orders.count).not.toHaveBeenCalled();
    expect(prisma.product_variants.findMany).not.toHaveBeenCalled();
  });

  it('scopes all reads to the selected team, active undeleted orders, while keeping cash pending', async () => {
    const result = await service.orders(userId, { teamId, page: 2, limit: 15 });
    expect(prisma.orders.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          team_id: teamId,
          deleted_at: null,
          order_status: { notIn: ['CANCELLED', 'FULFILLED'] },
          payment_status: { notIn: ['REFUNDED', 'FAILED'] },
        }),
        skip: 15,
        take: 15,
      }),
    );
    expect(prisma.orders.count.mock.calls[0][0].where).toEqual(
      prisma.orders.findMany.mock.calls[0][0].where,
    );
    expect(result).toMatchObject({
      total: 1,
      page: 2,
      limit: 15,
      data: [
        {
          id: orderId,
          customerName: 'Khách An',
          volunteerName: 'TNV An lúc bán',
          paymentMethod: 'CASH',
          paymentStatus: 'PENDING',
          batched: false,
          items: [
            {
              key: `variant:${variantA}`,
              variantId: variantA,
              quantity: 3,
              isUnresolvedCombo: false,
            },
          ],
        },
      ],
    });
  });

  it('combines every filter with the permanent team and active-order scope', async () => {
    await service.orders(userId, {
      teamId,
      page: 1,
      limit: 15,
      q: 'ORD',
      volunteerId: userId,
      orderStatus: 'PAID',
      paymentStatus: 'SUCCESS',
      paymentMethod: 'TRANSFER',
      from: '2026-12-05T17:00:00.000Z',
      to: '2026-12-06T16:59:59.999Z',
      variantId: variantA,
      batchState: 'UNBATCHED',
    });
    const query = JSON.stringify(prisma.orders.findMany.mock.calls[0][0].where);
    for (const expected of [
      teamId,
      'deleted_at',
      'CANCELLED',
      'FULFILLED',
      'ORD',
      'seller_user_id',
      'created_by_user_id',
      'PAID',
      'SUCCESS',
      'VIETQR',
      'MANUAL_TRANSFER',
      'created_at',
      '2026-12-05T17:00:00.000Z',
      variantA,
      'component_snapshot',
      'array_contains',
      'warehouse_batch_order',
    ]) {
      expect(query).toContain(expected);
    }
  });

  it('aggregates ALL matching orders beyond the list page cap, with exclusions enforced by the scoped query', async () => {
    prisma.orders.findMany.mockResolvedValue(
      Array.from({ length: 151 }, (_, index) => row(`${index}`)),
    );
    const result = await service.summary(userId, {
      teamId,
      filters: {},
      selection: { mode: 'ALL', excludedOrderIds: [otherId] },
    });
    const query = prisma.orders.findMany.mock.calls[0][0];
    expect(query.take).toBeUndefined();
    expect(query.skip).toBeUndefined();
    expect(query.where).toMatchObject({
      team_id: teamId,
      deleted_at: null,
      id: { notIn: [otherId] },
    });
    expect(result).toMatchObject({
      orderCount: 151,
      totalAmountVnd: 6795000,
      totalQuantity: 453,
      productCount: 1,
      unresolvedComboCount: 0,
      items: [{ variantId: variantA, quantity: 453 }],
    });
  });

  it('reapplies team, deleted and completed protections to explicit ids instead of trusting the client', async () => {
    prisma.orders.findMany.mockResolvedValue([row()]);
    const result = await service.summary(userId, {
      teamId,
      filters: { paymentStatus: 'PENDING' },
      selection: { mode: 'EXPLICIT', orderIds: [orderId, otherId] },
    });
    expect(prisma.orders.findMany.mock.calls[0][0].where).toMatchObject({
      team_id: teamId,
      deleted_at: null,
      order_status: { notIn: ['CANCELLED', 'FULFILLED'] },
      id: { in: [orderId, otherId] },
    });
    expect(result.orderCount).toBe(1);
  });

  it('returns zeros for no explicit ids after verifying access, without reading all orders', async () => {
    expect(
      await service.summary(userId, {
        teamId,
        filters: {},
        selection: { mode: 'EXPLICIT', orderIds: [] },
      }),
    ).toEqual({
      orderCount: 0,
      totalAmountVnd: 0,
      totalQuantity: 0,
      productCount: 0,
      unresolvedComboCount: 0,
      items: [],
    });
    expect(access.requireMembership).toHaveBeenCalledWith(userId, teamId, true);
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it('expands the persisted combo snapshot with order quantity and combines a directly ordered component', async () => {
    prisma.orders.findMany.mockResolvedValue([
      {
        ...row(),
        items: [
          {
            variant_id: null,
            combo_id: comboId,
            title_snapshot: 'Combo cũ',
            quantity: 2,
            component_snapshot: [
              { variant_id: variantA, quantity: 3, sku: 'A' },
              { variant_id: variantB, quantity: 1, sku: 'B' },
            ],
          },
          ...row().items,
        ],
      },
    ]);
    const result = await service.summary(userId, {
      teamId,
      filters: { variantId: variantA },
      selection: { mode: 'ALL' },
    });
    expect(result.totalQuantity).toBe(11);
    expect(result.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ variantId: variantA, quantity: 9 }),
        expect.objectContaining({
          variantId: variantB,
          quantity: 2,
          name: 'Món B Cay',
        }),
      ]),
    );
    expect(prisma.orders.findMany.mock.calls[0][0].select.items).toBeTruthy();
  });

  it('keeps an unresolved combo visible with a warning flag rather than inventing its current recipe', async () => {
    prisma.orders.findMany.mockResolvedValue([
      {
        ...row(),
        items: [
          {
            variant_id: null,
            combo_id: comboId,
            title_snapshot: 'Combo không còn snapshot',
            quantity: 2,
            component_snapshot: null,
          },
        ],
      },
    ]);
    const result = await service.summary(userId, {
      teamId,
      filters: {},
      selection: { mode: 'ALL' },
    });
    expect(result).toMatchObject({
      productCount: 1,
      unresolvedComboCount: 1,
      items: [
        {
          key: `combo:${comboId}`,
          name: 'Combo không còn snapshot',
          quantity: 2,
          variantId: null,
          isUnresolvedCombo: true,
        },
      ],
    });
  });

  it('handles an order disappearing or being cancelled while selected without counting stale client data', async () => {
    prisma.orders.findMany.mockResolvedValue([]);
    const result = await service.summary(userId, {
      teamId,
      filters: {},
      selection: { mode: 'EXPLICIT', orderIds: [orderId] },
    });
    expect(result.orderCount).toBe(0);
    expect(result.items).toEqual([]);
  });

  it('rejects a reversed date interval before reading orders', async () => {
    await expect(
      service.orders(userId, {
        teamId,
        page: 1,
        limit: 15,
        from: '2026-12-07T00:00:00Z',
        to: '2026-12-06T00:00:00Z',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });
});

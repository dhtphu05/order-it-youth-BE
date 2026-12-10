import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  OrderStatus,
  type Prisma,
  warehouse_handover_status as Status,
} from '@prisma/client';
import {
  RecoverWarehouseOrderDto,
  TeamWarehouseMineQueryDto,
  TeamWarehouseOrdersQueryDto,
} from './team-warehouse-dto';
import {
  aggregateWarehousePickList,
  linkedOrder,
  readWarehouseOrder,
  readUnbatchedOrder,
  warehouseOrderPhase,
  warehouseVolunteerIdentity,
} from './team-warehouse-read-model';
import { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';

const variantId = '70186822-3c1f-44be-a540-2a4ef145a3d5';
const requestId = '70b33b85-c7b8-4f18-b418-5bb4a726c183';
const teamId = 'd4077bb4-f589-4018-8e15-fef185097921';
const baseState = {
  status: Status.WAITING,
  volunteer_handed_over_at: null,
  customer_handed_over_at: null,
  bombed_at: null,
  order: { order_status: OrderStatus.CREATED },
};
const line = {
  variantId,
  sku: 'SKU1',
  name: 'Túi',
  quantity: 5,
  teamSupply: 2,
  centralRemaining: 3,
};

describe('team warehouse read model', () => {
  const handedOverAt = new Date('2026-11-15T01:15:00.000Z');
  const failedAt = new Date('2026-11-15T05:30:00.000Z');

  function readDelivery({
    confirmed = true,
    quantity = 5,
    status = OrderStatus.CREATED as OrderStatus,
    shipmentStatus = 'ASSIGNED',
    paymentStatus = 'PENDING',
    reason = null as string | null,
    attempts = 0,
    actor = 'tnv',
    awaitingHandover = false,
  } = {}) {
    return readWarehouseOrder({
      ...baseState,
      id: 'row',
      order_id: 'order',
      batch_id: 'batch',
      code: 'ABC234',
      status: Status.HANDED_OVER,
      volunteer_id: awaitingHandover ? null : 'tnv',
      volunteer_handed_over_at: confirmed && !awaitingHandover ? handedOverAt : null,
      batch: { workflow_version: 2, team_id: teamId },
      order: {
        id: 'order',
        team_id: teamId,
        order_status: status,
        payment_status: paymentStatus,
        payment_method: 'VIETQR',
        shipment: { status: shipmentStatus, assigned_user_id: 'tnv' },
        delivery_attempts: attempts,
        delivery_failed_at: attempts ? failedAt : null,
        delivery_failed_reason: reason,
        updated_at: handedOverAt,
        payments: [],
      },
      lines: [{ quantity: 5, volunteer_qty: awaitingHandover ? 0 : quantity, leader_qty: awaitingHandover ? 5 : 0 }],
    } as any, actor);
  }

  it('exposes delivery actions only for the volunteer with confirmed complete handover', () => {
    expect(readDelivery()).toMatchObject({
      phase: 'AT_VOLUNTEER',
      deliveryStatus: 'READY',
      canDeliver: true,
      canReportDeliveryFailure: true,
      canRetryDelivery: false,
    });
    for (const state of [{ confirmed: false }, { quantity: 4 }, { actor: 'seller' }]) {
      expect(readDelivery(state)).toMatchObject({
        canDeliver: false,
        canReportDeliveryFailure: false,
        canRetryDelivery: false,
      });
    }
    expect(readDelivery({ quantity: 4 })).toMatchObject({
      phase: 'AT_VOLUNTEER',
      deliveryStatus: 'WAITING_HANDOVER',
    });
  });

  it('offers only the explicit early delivery action to the assigned TNV while the leader holds the goods', () => {
    expect(readDelivery({ awaitingHandover: true })).toMatchObject({
      phase: 'AT_LEADER',
      deliveryStatus: 'WAITING_HANDOVER',
      canDeliver: false,
      canRecordDeliveryBeforeHandover: true,
      canReportDeliveryFailure: false,
    });
    expect(readDelivery({ awaitingHandover: true, actor: 'other' })).toMatchObject({
      canRecordDeliveryBeforeHandover: false,
    });
    expect(readDelivery({ awaitingHandover: true, status: OrderStatus.FULFILLED, shipmentStatus: 'DELIVERED' })).toMatchObject({
      canRecordDeliveryBeforeHandover: false,
    });
  });

  it('separates the failed outcome from held stock and shows the same failure after reopening', () => {
    const reason = 'Khách từ chối nhận · Hẹn nhận lại lúc 17h';
    const failed = readDelivery({ status: OrderStatus.DELIVERY_FAILED, reason, attempts: 2 });
    expect(failed).toMatchObject({
      phase: 'AT_VOLUNTEER',
      deliveryStatus: 'FAILED',
      deliveryAttempts: 2,
      deliveryFailedAt: failedAt.toISOString(),
      deliveryFailedReason: 'Hẹn nhận lại lúc 17h',
      refusalReason: 'Hẹn nhận lại lúc 17h',
      canDeliver: false,
      canReportDeliveryFailure: false,
      canRetryDelivery: true,
      items: [{ volunteerHeld: 5 }],
    });
    expect(readDelivery({ reason, attempts: 2 })).toMatchObject({
      deliveryStatus: 'READY',
      deliveryAttempts: 2,
      deliveryFailedReason: 'Hẹn nhận lại lúc 17h',
      refusalReason: null,
    });
  });

  it('shows a delivered order can still be pending payment', () => {
    expect(readDelivery({ status: OrderStatus.FULFILLED, quantity: 0 })).toMatchObject({
      phase: 'DELIVERED',
      deliveryStatus: 'DELIVERED',
      paymentStatus: 'PENDING',
      canReportDeliveryFailure: false,
      canRetryDelivery: false,
    });
  });

  it('allows a paid refusal report only with complete handover and no current escalation', () => {
    expect(readDelivery({ paymentStatus: 'SUCCESS' })).toMatchObject({ canReportPaidRefusal: true });
    expect(readDelivery({ paymentStatus: 'SUCCESS', quantity: 4 })).toMatchObject({ canReportPaidRefusal: false });
    expect(readDelivery()).toMatchObject({ canReportPaidRefusal: false });
    const reason = 'Khách từ chối nhận · Khách hẹn lại';
    expect(readDelivery({ paymentStatus: 'SUCCESS', reason, attempts: 1, status: OrderStatus.DELIVERY_FAILED }))
      .toMatchObject({ canReportPaidRefusal: false });
    expect(readDelivery({ paymentStatus: 'SUCCESS', reason, attempts: 1 }))
      .toMatchObject({ canReportPaidRefusal: true });
  });

  it('exposes the stored payment method for batched and unbatched cash orders', () => {
    const order = {
      id: 'order',
      code: 'ABC234',
      full_name: 'Khách hàng',
      order_status: 'FULFILLED',
      payment_status: 'SUCCESS',
      payment_method: 'CASH',
      grand_total_vnd: 45000,
      updated_at: new Date(),
      fulfilled_at: new Date(),
      payments: [],
    };
    expect(linkedOrder).toMatchObject({ payment_method: true });
    expect(
      readWarehouseOrder({
        ...baseState,
        id: 'row',
        order_id: order.id,
        batch_id: 'batch',
        batch: { workflow_version: 2, team_id: teamId },
        code: order.code,
        order,
        lines: [],
      } as any),
    ).toMatchObject({
      paymentMethod: 'CASH',
      paymentStatus: 'SUCCESS',
      phase: 'DELIVERED',
    });
    expect(readUnbatchedOrder(order as any, null, [], 'seller')).toMatchObject({
      paymentMethod: 'CASH',
      paymentStatus: 'SUCCESS',
      phase: 'DELIVERED',
    });
    expect(
      readWarehouseOrder({
        ...baseState,
        id: 'old-row',
        order_id: null,
        batch_id: 'batch',
        order: null,
        lines: [],
      } as any),
    ).toMatchObject({ paymentMethod: null });
  });

  it('requires the historical handover to match the volunteer who delivered', () => {
    const order = {
      id: 'order',
      code: 'ABC234',
      seller_user_id: 'seller',
      order_status: 'FULFILLED',
      shipment: { assigned_user_id: 'tnv', status: 'DELIVERED' },
      fulfilled_at: handedOverAt,
      updated_at: handedOverAt,
      payments: [],
    } as any;
    const receipt = {
      status: Status.HANDED_OVER,
      handed_over_at: handedOverAt,
      recipient_id: 'other',
      batch: { workflow_version: 1, team_id: 'team' },
    };

    expect(readUnbatchedOrder(order, null, [], 'tnv', receipt))
      .toMatchObject({ deliveryHandoverPending: true });
    expect(readUnbatchedOrder(order, null, [], 'tnv', { ...receipt, recipient_id: 'tnv' }))
      .toMatchObject({ deliveryHandoverPending: false });
  });

  it('advertises unbatched failure and retry only for the assigned volunteer', () => {
    const order = {
      id: 'order',
      code: 'ABC234',
      team_id: 'team',
      seller_user_id: 'seller',
      order_status: 'CREATED',
      shipment: { assigned_user_id: 'tnv', status: 'ASSIGNED' },
      deleted_at: null,
      stock_restored_at: null,
      updated_at: handedOverAt,
      payments: [],
    } as any;
    expect(readUnbatchedOrder(order, null, [], 'tnv')).toMatchObject({
      canReportDeliveryFailure: true,
      canRetryDelivery: false,
      canRecordDeliveryBeforeHandover: true,
    });
    order.order_status = 'DELIVERY_FAILED';
    order.shipment.status = 'FAILED';
    expect(readUnbatchedOrder(order, null, [], 'tnv')).toMatchObject({
      deliveryStatus: 'FAILED',
      canReportDeliveryFailure: false,
      canRetryDelivery: true,
      canRecordDeliveryBeforeHandover: false,
    });
    expect(readUnbatchedOrder(order, null, [], 'seller')).toMatchObject({
      canReportDeliveryFailure: false,
      canRetryDelivery: false,
    });
    expect(readUnbatchedOrder(order, null, [], 'tnv', {
      status: Status.HANDED_OVER,
      handed_over_at: handedOverAt,
      recipient_id: 'tnv',
      batch: { workflow_version: 1, team_id: 'team' },
    })).toMatchObject({
      canReportDeliveryFailure: false,
      canRetryDelivery: false,
    });
  });

  it('classifies handover phases separately from payment', () => {
    expect(warehouseOrderPhase(baseState)).toBe('AT_CENTRAL');
    expect(
      warehouseOrderPhase({ ...baseState, status: Status.NEEDS_STOCK }),
    ).toBe('NEEDS_STOCK');
    expect(
      warehouseOrderPhase({ ...baseState, status: Status.HANDED_OVER }),
    ).toBe('AT_LEADER');
    expect(
      warehouseOrderPhase({
        ...baseState,
        volunteer_handed_over_at: new Date(),
      }),
    ).toBe('AT_VOLUNTEER');
    expect(
      warehouseOrderPhase({
        ...baseState,
        customer_handed_over_at: new Date(),
      }),
    ).toBe('DELIVERED');
    expect(
      warehouseOrderPhase({
        ...baseState,
        volunteer_handed_over_at: new Date(),
        bombed_at: new Date(),
      }),
    ).toBe('CANCELLED');
  });

  it('uses the assigned member’s profile when an older shipment has only a user id', () => {
    const order = {
      seller_user_id: null,
      seller_name_snapshot: null,
      seller: null,
      shipment: {
        assigned_user_id: 'assigned',
        assigned_name: ' ',
        assigned_user: { full_name: 'Trần Bình', role: 'STAFF' as const },
      },
    };
    expect(warehouseVolunteerIdentity(order)).toEqual({
      id: 'assigned',
      name: 'Trần Bình',
    });
    expect(
      warehouseVolunteerIdentity(
        {
          ...order,
          shipment: {
            ...order.shipment,
            assigned_user: { full_name: 'Quản trị viên', role: 'ADMIN' },
          },
        },
        { recipient_id: 'assigned', recipient_name: 'Quản trị viên' },
      ),
    ).toEqual({ id: null, name: null });
    expect(
      warehouseVolunteerIdentity({
        ...order,
        seller_user_id: 'seller',
        seller_name_snapshot: '',
        seller: { full_name: 'Nguyễn An' },
      }),
    ).toEqual({ id: 'seller', name: 'Nguyễn An' });
    expect(
      warehouseVolunteerIdentity({
        ...order,
        seller_user_id: 'seller',
      }),
    ).toEqual({ id: 'seller', name: null });
    expect(
      warehouseVolunteerIdentity(null, {
        recipient_id: 'previous',
        recipient_name: 'TNV cũ',
      }),
    ).toEqual({ id: 'previous', name: 'TNV cũ' });
  });

  it('subtracts reused quantities by SKU and ignores canceled rows', () => {
    expect(
      aggregateWarehousePickList([
        { phase: 'AT_CENTRAL', items: [line] },
        {
          phase: 'AT_LEADER',
          items: [{ ...line, quantity: 7, centralRemaining: 0 }],
        },
        { phase: 'CANCELLED', items: [line] },
      ]),
    ).toEqual([
      {
        variantId,
        sku: 'SKU1',
        name: 'Túi',
        quantity: 12,
        teamSupply: 4,
        centralRequired: 8,
        centralRemaining: 3,
      },
    ]);
  });
});

describe('team warehouse delivery query and history', () => {
  function fixture() {
    const delegates = {
      orders: {
        aggregate: jest.fn().mockResolvedValue({ _count: 0, _sum: { grand_total_vnd: null } }),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      warehouse_batch_orders: { findFirst: jest.fn().mockResolvedValue({ id: 'row' }) },
      warehouse_order_lines: { fields: { quantity: Symbol('line quantity') } },
      product_variants: { findMany: jest.fn().mockResolvedValue([]) },
      audit_logs: { findMany: jest.fn().mockResolvedValue([
        { id: 'log-3', action: 'TEAM_WAREHOUSE_DELIVERY_RETRY', details: {}, created_at: new Date('2026-11-15T06:30:00Z'), actor_user: null },
        { id: 'log-2', action: 'TEAM_WAREHOUSE_PAID_REFUSAL', details: { reason: 'Khách từ chối', team_id: 'private' }, created_at: new Date('2026-11-15T05:30:00Z'), actor_user: { full_name: 'Hoàng An' } },
        { id: 'log-1', action: 'TEAM_WAREHOUSE_DELIVERY_FAILED', details: { reason: 'Khách vắng nhà', unrelated: true }, created_at: new Date('2026-11-15T04:30:00Z'), actor_user: { full_name: 'Hải An' } },
      ]) },
    };
    const db = {
      ...delegates,
      $transaction: jest.fn(async (run) => typeof run === 'function' ? run(delegates) : Promise.all(run)),
    };
    const service = new TeamWarehouseReadService(db as unknown as PrismaService);
    return { db, service };
  }

  it('counts active assigned orders in the delivery queue without requiring a batch', async () => {
    const { db, service } = fixture();
    await service.mine({ teamId, focus: 'DELIVERY', page: 1, limit: 10 }, 'tnv');
    const where = db.orders.findMany.mock.calls[0][0].where;
    expect(db.orders.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(where.AND[0]).toMatchObject({
      order_status: { notIn: ['CANCELLED', 'FULFILLED', 'DELIVERY_FAILED'] },
      stock_restored_at: null,
      shipment: { assigned_user_id: 'tnv', status: { in: ['ASSIGNED', 'IN_TRANSIT'] } },
      OR: expect.arrayContaining([
        { seller_user_id: { not: null } },
        { seller_name_snapshot: { not: null } },
        { warehouse_batch_order: { batch: { workflow_version: 2 } } },
      ]),
      NOT: { warehouse_batch_order: { OR: [
        { bombed_at: { not: null } },
        { customer_handed_over_at: { not: null } },
      ] } },
    });
  });

  it('filters my completed orders and totals before paging without dropping ownership or search', async () => {
    const { db, service } = fixture();
    const query = plainToInstance(TeamWarehouseMineQueryDto, {
      teamId,
      focus: 'COMPLETED',
      page: '2',
      limit: '10',
      q: 'ABC',
      paymentMethod: 'CASH',
    });
    await expect(validate(query)).resolves.toEqual([]);
    await service.mine(query, 'tnv');
    const calls = db.orders.findMany.mock.calls as [Prisma.ordersFindManyArgs][];
    const { where, skip, take } = calls[0][0];
    expect(db.orders.aggregate).toHaveBeenCalledWith({
      where,
      _count: true,
      _sum: { grand_total_vnd: true },
    });
    expect([skip, take]).toEqual([10, 10]);
    expect(where).toMatchObject({
      team_id: teamId,
      deleted_at: null,
      payment_method: 'CASH',
      order_status: { not: OrderStatus.CANCELLED },
      warehouse_batch_order: { isNot: { bombed_at: { not: null } } },
      OR: [
        { order_status: OrderStatus.FULFILLED },
        { shipment: { status: 'DELIVERED' } },
        { warehouse_batch_order: { customer_handed_over_at: { not: null } } },
      ],
    });
    expect(where).toHaveProperty('AND.0.OR', [
      { seller_user_id: 'tnv' },
      {
        warehouse_batch_order: {
          volunteer_id: 'tnv',
          batch: { workflow_version: 2 },
        },
      },
      {
        warehouse_batch_order: {
          recipient_id: 'tnv',
          status: 'HANDED_OVER',
          batch: { workflow_version: 1 },
        },
      },
      {
        shipment: { assigned_user_id: 'tnv' },
        OR: [
          { seller_user_id: { not: null } },
          { seller_name_snapshot: { not: null } },
          { warehouse_batch_order: { batch: { workflow_version: 2 } } },
        ],
      },
    ]);
    expect(where).toHaveProperty(
      'AND.1.OR',
      expect.arrayContaining([{ code: { contains: 'ABC', mode: 'insensitive' } }]),
    );
    expect(where).not.toHaveProperty('payment_status');
  });

  it('uses the order scope and approved audit actions for team history, exposing only safe fields', async () => {
    const { db, service } = fixture();
    const result = await service.deliveryHistory('order', { teamId, actorId: 'tnv' });
    expect(db.warehouse_batch_orders.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        order_id: 'order',
        batch: { workflow_version: 2, team_id: teamId },
        order: { is: expect.objectContaining({
          team_id: teamId,
          deleted_at: null,
          team: expect.objectContaining({
            is_active: true,
            members: { some: expect.objectContaining({ user_id: 'tnv', user: { role: 'STAFF' } }) },
          }),
        }) },
        OR: expect.arrayContaining([
          { volunteer_id: 'tnv' },
          { order: { OR: [{ seller_user_id: 'tnv' }, { created_by_user_id: 'tnv' }] } },
          expect.objectContaining({ batch: { leader_id: 'tnv' } }),
        ]),
      }),
    }));
    expect(db.audit_logs.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { entity: 'ORDER', entity_id: 'order', action: { in: expect.arrayContaining([
        'TEAM_WAREHOUSE_DELIVERY_FAILED', 'TEAM_WAREHOUSE_DELIVERY_RETRY', 'TEAM_WAREHOUSE_PAID_REFUSAL',
      ]) } },
      take: 50,
    }));
    expect(result.data).toEqual([
      { id: 'log-1', kind: 'FAILED', reason: 'Khách vắng nhà', createdAt: '2026-11-15T04:30:00.000Z', actorName: 'Hải An' },
      { id: 'log-2', kind: 'ESCALATED', reason: 'Khách từ chối', createdAt: '2026-11-15T05:30:00.000Z', actorName: 'Hoàng An' },
      { id: 'log-3', kind: 'RETRY', reason: null, createdAt: '2026-11-15T06:30:00.000Z', actorName: null },
    ]);
  });

  it('exposes unbatched delivery events only to the assigned member or active team manager', async () => {
    const { db, service } = fixture();
    db.warehouse_batch_orders.findFirst.mockResolvedValueOnce(null);
    db.orders.findFirst.mockResolvedValueOnce({ id: 'order' });
    const history = await service.deliveryHistory('order', { teamId, actorId: 'tnv' });
    expect(history.data).toHaveLength(3);
    expect(db.orders.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'order', team_id: teamId, warehouse_batch_order: null, deleted_at: null,
      team: { is_active: true, members: { some: { user_id: 'tnv', user: { role: 'STAFF' } } } },
      AND: expect.arrayContaining([{
        OR: expect.arrayContaining([
          { shipment: { assigned_user_id: 'tnv' } },
          { team: { members: { some: { user_id: 'tnv', role: 'MANAGER', user: { role: 'STAFF' } } } } },
        ]),
      }]),
    });
  });

  it('never accesses audit rows for an order outside the authenticated scope', async () => {
    const { db, service } = fixture();
    db.warehouse_batch_orders.findFirst.mockResolvedValue(null);
    await expect(service.deliveryHistory('order', { teamId, actorId: 'other' })).rejects.toBeInstanceOf(NotFoundException);
    expect(db.audit_logs.findMany).not.toHaveBeenCalled();
  });
});

describe('team warehouse request validation', () => {
  it('validates nested item boundaries and rejects duplicate SKUs', async () => {
    const item = { variantId, good: 1, damaged: 0 };
    expect(
      await validate(
        plainToInstance(RecoverWarehouseOrderDto, { requestId, items: [item] }),
      ),
    ).toEqual([]);
    expect(
      await validate(
        plainToInstance(RecoverWarehouseOrderDto, {
          requestId,
          items: [item, item],
        }),
      ),
    ).not.toEqual([]);
    expect(
      await validate(
        plainToInstance(RecoverWarehouseOrderDto, {
          requestId,
          items: [{ ...item, damaged: -1 }],
        }),
      ),
    ).not.toEqual([]);
  });

  it('parses false as false and rejects malformed team scopes', async () => {
    const query = plainToInstance(TeamWarehouseOrdersQueryDto, {
      teamId,
      pendingRecovery: 'false',
    });
    expect(query.pendingRecovery).toBe(false);
    expect(await validate(query)).toEqual([]);
    expect(
      await validate(
        plainToInstance(TeamWarehouseOrdersQueryDto, {
          teamId: 'other-team',
          pendingRecovery: 'unknown',
        }),
      ),
    ).not.toEqual([]);
  });
});

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { OrderStatus, shipment_status } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';

const orderId = '40b89ebf-7957-4dfe-8be3-2968d45de3a0';
const teamId = '20075865-85fc-4d6c-8528-1d7f518ceb31';
const volunteerId = '96ba6387-0497-4a0a-807a-a358418a569b';
const leaderId = '470b695a-40e0-44b2-948d-87bbb5544564';
const reason = 'Khách hẹn giao lại chiều mai';

// The warehouse command delegates read the same mutable fixture after acquiring
// the order lock. Updates here let replay tests exercise successive attempts.
function fixture() {
  const order = {
    id: orderId,
    team_id: teamId,
    seller_user_id: volunteerId as string | null,
    seller_name_snapshot: 'TNV' as string | null,
    order_status: 'CREATED' as OrderStatus,
    payment_status: 'PENDING' as 'PENDING' | 'SUCCESS',
    payment_method: 'VIETQR',
    grand_total_vnd: 20000,
    deleted_at: null as Date | null,
    stock_restored_at: null as Date | null,
    updated_at: new Date('2026-12-06T02:00:00Z'),
    delivery_attempts: 0,
    delivery_failed_at: null as Date | null,
    delivery_failed_reason: null as string | null,
    shipment: {
      status: 'ASSIGNED' as shipment_status,
      assigned_user_id: volunteerId,
    },
  };
  const row = {
    id: 'warehouse-order',
    order_id: orderId,
    batch_id: 'batch',
    batch: { workflow_version: 2, team_id: teamId, leader_id: leaderId },
    status: 'HANDED_OVER',
    volunteer_id: volunteerId as string | null,
    volunteer_handed_over_at: new Date() as Date | null,
    customer_handed_over_at: null as Date | null,
    bombed_at: null,
    order,
    lines: [
      { variant_id: 'variant', quantity: 2, volunteer_qty: 2, leader_qty: 0 },
    ],
  };
  const createAudit = jest.fn();
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ role: 'MANAGER', full_name: 'TNV', phone: null }]),
    warehouse_batch_orders: {
      findUnique: jest.fn(async (): Promise<typeof row | null> => row),
      findMany: jest.fn(async () => [row]),
      update: jest.fn(({ data }: { data: object }) => Object.assign(row, data)),
    },
    orders: {
      findMany: jest.fn(),
      findUnique: jest.fn(async () => order),
      update: jest.fn(({ data }) => {
        const attempts = data.delivery_attempts?.increment ?? 0;
        Object.assign(order, {
          ...data,
          delivery_attempts: order.delivery_attempts + attempts,
          updated_at: new Date(order.updated_at.getTime() + 1),
        });
        return order;
      }),
    },
    shipments: {
      update: jest.fn(({ data }: { data: object }) =>
        Object.assign(order.shipment, data),
      ),
      upsert: jest.fn(({ update }: { update: object }) =>
        Object.assign(order.shipment, update),
      ),
    },
    warehouse_order_lines: { findMany: jest.fn(), update: jest.fn() },
    warehouse_volunteer_pool: { findMany: jest.fn().mockResolvedValue([]) },
    warehouse_team_stock: { upsert: jest.fn() },
    product_variants: { findMany: jest.fn().mockResolvedValue([]) },
    idempotency_keys: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    audit_logs: {
      create: createAudit,
      findFirst: jest.fn(({ where }) =>
        createAudit.mock.calls.find(([{ data }]) =>
          data.action === where.action && data.details.deliveryAttempts === where.details.equals,
        )?.[0].data,
      ),
    },
  };
  const commands = new TeamWarehouseCommands({
    $transaction: (run: (database: typeof tx) => unknown) => run(tx),
  } as unknown as PrismaService);
  const report = (attempts = 0, detail = reason) =>
    commands.reportDeliveryFailure(volunteerId, teamId, orderId, {
      reason: detail,
      expectedDeliveryAttempts: attempts,
    });
  const retry = (attempts = 1) =>
    commands.retryDelivery(volunteerId, teamId, orderId, attempts);
  return { tx, row, order, commands, report, retry };
}

describe('team warehouse delivery outcomes', () => {
  it('records one failure with its actor, keeps custody and money, accepts replay and rejects stale changes', async () => {
    const { tx, row, order, report } = fixture();
    await expect(report()).resolves.toEqual({ ok: true });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.warehouse_batch_orders.findUnique.mock.invocationCallOrder[0],
    );
    expect(order).toMatchObject({
      order_status: 'DELIVERY_FAILED',
      delivery_failed_at: expect.any(Date),
      delivery_failed_reason: reason,
      delivery_attempts: 1,
      payment_status: 'PENDING',
      payment_method: 'VIETQR',
      grand_total_vnd: 20000,
      shipment: { status: 'FAILED', assigned_user_id: volunteerId },
    });
    expect(row.lines[0].volunteer_qty).toBe(2);
    expect(tx.warehouse_order_lines.update).not.toHaveBeenCalled();
    expect(tx.warehouse_batch_orders.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor_user_id: volunteerId,
        entity_id: orderId,
        action: 'TEAM_WAREHOUSE_DELIVERY_FAILED',
        details: expect.objectContaining({ reason, deliveryAttempts: 1 }),
      }),
    });
    await expect(report()).resolves.toEqual({ ok: true });
    await expect(report(0, 'Lý do khác')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('lets the same holder retry once and does not let a stale attempt overwrite a newer result', async () => {
    const { commands, tx, order, report, retry } = fixture();
    await report();
    const failedAt = order.delivery_failed_at;
    await expect(
      commands.delivered(volunteerId, teamId, orderId),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(retry()).resolves.toEqual({ ok: true });
    await expect(retry()).resolves.toEqual({ ok: true });
    await expect(report()).rejects.toBeInstanceOf(ConflictException);
    await expect(
      commands.delivered(volunteerId, teamId, orderId, 0),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(order).toMatchObject({
      order_status: 'CREATED',
      delivery_attempts: 1,
      delivery_failed_reason: reason,
      delivery_failed_at: failedAt,
      shipment: { status: 'ASSIGNED' },
    });
    expect(
      tx.audit_logs.create.mock.calls.map(([event]) => event.data.action),
    ).toEqual([
      'TEAM_WAREHOUSE_DELIVERY_FAILED',
      'TEAM_WAREHOUSE_DELIVERY_RETRY',
    ]);
    await report(1);
    await expect(retry()).rejects.toBeInstanceOf(ConflictException);
    expect(order.delivery_attempts).toBe(2);
  });

  it('reports and retries an assigned unbatched sale without moving goods or changing payment', async () => {
    const { commands, tx, order, report, retry } = fixture();
    tx.warehouse_batch_orders.findUnique.mockResolvedValue(null);
    order.order_status = 'PAID';
    order.payment_status = 'SUCCESS';

    await expect(report()).resolves.toEqual({ ok: true });
    await expect(report()).resolves.toEqual({ ok: true });
    await expect(report(0, 'Khách từ chối')).rejects.toBeInstanceOf(ConflictException);
    await expect(retry(0)).rejects.toBeInstanceOf(ConflictException);
    expect(order).toMatchObject({
      order_status: 'DELIVERY_FAILED',
      delivery_attempts: 1,
      delivery_failed_reason: reason,
      payment_status: 'SUCCESS',
      shipment: { status: 'FAILED', assigned_user_id: volunteerId },
    });

    await expect(retry()).resolves.toEqual({ ok: true });
    await expect(retry()).resolves.toEqual({ ok: true });
    await expect(report()).rejects.toBeInstanceOf(ConflictException);
    expect(order).toMatchObject({
      order_status: 'PAID',
      payment_status: 'SUCCESS',
      shipment: { status: 'ASSIGNED', assigned_user_id: volunteerId },
    });
    expect(tx.audit_logs.create.mock.calls.map(([{ data }]) => ({
      action: data.action, details: data.details,
    }))).toEqual([
      {
        action: 'TEAM_WAREHOUSE_DELIVERY_FAILED',
        details: { batch_id: null, team_id: teamId, volunteer_id: volunteerId, deliveryAttempts: 1, reason },
      },
      {
        action: 'TEAM_WAREHOUSE_DELIVERY_RETRY',
        details: { batch_id: null, team_id: teamId, volunteer_id: volunteerId, deliveryAttempts: 1 },
      },
    ]);
    expect(tx.warehouse_order_lines.update).not.toHaveBeenCalled();
    expect(tx.warehouse_batch_orders.update).not.toHaveBeenCalled();

    await expect(commands.delivered(volunteerId, teamId, orderId, 1, true))
      .resolves.toEqual({ ok: true });
  });

  it('blocks unauthorized or ended unbatched attempts without changing any state', async () => {
    const { commands, tx, order, report, retry } = fixture();
    tx.warehouse_batch_orders.findUnique.mockResolvedValue(null);
    const input = { reason, expectedDeliveryAttempts: 0 };
    await expect(commands.reportDeliveryFailure(leaderId, teamId, orderId, input))
      .rejects.toBeInstanceOf(ForbiddenException);
    await expect(commands.retryDelivery(volunteerId, leaderId, orderId, 0))
      .rejects.toBeInstanceOf(ForbiddenException);
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(report()).rejects.toBeInstanceOf(ForbiddenException);

    order.shipment.status = 'DELIVERED';
    await expect(report()).rejects.toBeInstanceOf(ConflictException);
    await expect(retry(0)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.orders.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });

  it('caps legacy recovery after some of its stock went to an unbatched delivery', async () => {
    const { commands, tx, row, order } = fixture();
    Object.assign(row, { bombed_at: new Date() });
    order.order_status = 'CANCELLED';
    tx.warehouse_order_lines.findMany.mockResolvedValue([
      { ...row.lines[0], name: 'Bánh mì' },
    ]);
    tx.orders.findMany.mockResolvedValue([{
      code: 'OUTSIDE',
      warehouse_batch_order: null,
      items: [{
        variant_id: row.lines[0].variant_id,
        title_snapshot: 'Bánh mì',
        quantity: 1,
        combo_id: null,
        component_snapshot: null,
      }],
    }]);
    const recover = (good: number) => commands.recover(leaderId, teamId, orderId, {
      items: [{ variantId: row.lines[0].variant_id, good, damaged: 0 }],
      requestId: 'recover-item',
    });

    await expect(recover(2)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.warehouse_order_lines.update).not.toHaveBeenCalled();
    expect(tx.warehouse_team_stock.upsert).not.toHaveBeenCalled();

    await expect(recover(1)).resolves.toEqual({ ok: true });
    expect(tx.warehouse_team_stock.upsert).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.warehouse_order_lines.findMany.mock.invocationCallOrder[0],
    );
  });

  it('escalates a paid failure to admin without counting it again and permits self-retry', async () => {
    const { commands, tx, order, report, retry } = fixture();
    order.order_status = 'PAID';
    order.payment_status = 'SUCCESS';
    await report();
    const snapshotBeforeEscalation = order.updated_at.toISOString();
    const failedAt = order.delivery_failed_at;
    const escalate = () =>
      commands.reportPaidRefusal(
        leaderId,
        teamId,
        orderId,
        'Khách xin hẹn lại',
        snapshotBeforeEscalation,
      );
    await escalate();
    await escalate();
    expect(order.delivery_attempts).toBe(1);
    expect(order.payment_status).toBe('SUCCESS');
    expect(order.delivery_failed_reason).toBe(reason);
    expect(order.delivery_failed_at).toEqual(failedAt);
    await expect(report()).resolves.toEqual({ ok: true });
    expect(tx.audit_logs.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        actor_user_id: leaderId,
        action: 'TEAM_WAREHOUSE_PAID_REFUSAL',
        details: expect.objectContaining({
          reason: 'Khách xin hẹn lại',
          deliveryAttempts: 1,
        }),
      }),
    });
    await retry();
    await expect(escalate()).rejects.toBeInstanceOf(ConflictException);
    expect(order).toMatchObject({
      order_status: 'PAID',
      payment_status: 'SUCCESS',
      shipment: { status: 'ASSIGNED' },
    });
    expect(
      tx.audit_logs.create.mock.calls.map(([event]) => event.data.action),
    ).toEqual([
      'TEAM_WAREHOUSE_DELIVERY_FAILED',
      'TEAM_WAREHOUSE_PAID_REFUSAL',
      'TEAM_WAREHOUSE_DELIVERY_RETRY',
    ]);
  });

  it.each([
    'unconfirmed',
    'missing items',
    'short items',
    'deleted',
    'restored',
    'cancelled',
    'fulfilled',
  ] as const)(
    'blocks outcomes when custody or the order is %s',
    async (condition) => {
      const { commands, tx, row, order, report, retry } = fixture();
      switch (condition) {
        case 'unconfirmed':
          Object.assign(row, { volunteer_handed_over_at: null });
          break;
        case 'missing items':
          row.lines.length = 0;
          break;
        case 'short items':
          row.lines[0].volunteer_qty = 1;
          break;
        case 'deleted':
          order.deleted_at = new Date();
          break;
        case 'restored':
          order.stock_restored_at = new Date();
          break;
        case 'cancelled':
          order.order_status = 'CANCELLED';
          break;
        case 'fulfilled':
          order.order_status = 'FULFILLED';
          break;
      }
      await expect(report()).rejects.toBeInstanceOf(ConflictException);
      await expect(retry()).rejects.toBeInstanceOf(ConflictException);
      await expect(
        commands.delivered(volunteerId, teamId, orderId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.orders.update).not.toHaveBeenCalled();
      expect(tx.audit_logs.create).not.toHaveBeenCalled();
    },
  );

  it('requires the physical holder and their current active membership', async () => {
    const { commands, tx, report } = fixture();
    const input = { reason, expectedDeliveryAttempts: 0 };
    await expect(
      commands.reportDeliveryFailure(leaderId, teamId, orderId, input),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      commands.reportDeliveryFailure(volunteerId, leaderId, orderId, input),
    ).rejects.toBeInstanceOf(ForbiddenException);
    tx.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(report()).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.orders.update).not.toHaveBeenCalled();
  });

  it('keeps an incomplete order waiting and reopens a failed legacy attempt after confirmed handover', async () => {
    const { commands, tx, row, order } = fixture();
    row.volunteer_id = null;
    row.volunteer_handed_over_at = null;
    row.lines[0].volunteer_qty = 0;
    row.lines[0].leader_qty = 1;
    order.order_status = 'DELIVERY_FAILED';
    order.delivery_attempts = 1;
    order.shipment.status = 'FAILED';
    const confirm = () =>
      commands.handover(leaderId, teamId, row.batch_id, {
        orderIds: [orderId],
        volunteerId,
      });
    await expect(confirm()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.shipments.upsert).not.toHaveBeenCalled();
    row.lines[0].leader_qty = 2;
    await expect(confirm()).resolves.toEqual({ ok: true });
    await expect(confirm()).resolves.toEqual({ ok: true });
    expect(order).toMatchObject({
      order_status: 'CREATED',
      delivery_attempts: 1,
      shipment: { status: 'ASSIGNED', assigned_user_id: volunteerId },
    });
    expect(row.volunteer_handed_over_at).toBeInstanceOf(Date);
    expect(tx.shipments.upsert).toHaveBeenCalledTimes(1);
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('allows an unpaid transfer to be marked delivered without marking its payment paid', async () => {
    const { commands, tx, row, order } = fixture();
    await expect(
      commands.delivered(volunteerId, teamId, orderId, 0),
    ).resolves.toEqual({ ok: true });
    await expect(
      commands.delivered(volunteerId, teamId, orderId, 0),
    ).resolves.toEqual({ ok: true });
    expect(order).toMatchObject({
      order_status: 'FULFILLED',
      payment_status: 'PENDING',
      payment_method: 'VIETQR',
      shipment: { status: 'DELIVERED' },
    });
    expect(row.customer_handed_over_at).toBeInstanceOf(Date);
    expect(tx.warehouse_order_lines.update).toHaveBeenCalledTimes(1);
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('requires explicit confirmation and records an early delivery without moving the leader stock', async () => {
    const { commands, order, row, tx } = fixture();
    row.volunteer_id = null;
    row.volunteer_handed_over_at = null;
    row.lines[0].volunteer_qty = 0;
    row.lines[0].leader_qty = 2;

    await expect(commands.delivered(volunteerId, teamId, orderId, 0)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(commands.delivered(volunteerId, teamId, orderId, 0, true)).resolves.toEqual({ ok: true });
    await expect(commands.delivered(volunteerId, teamId, orderId, 0, true)).resolves.toEqual({ ok: true });

    expect(order).toMatchObject({ order_status: 'FULFILLED', payment_status: 'PENDING', shipment: { status: 'DELIVERED' } });
    expect(row).toMatchObject({ volunteer_id: null, volunteer_handed_over_at: null, customer_handed_over_at: expect.any(Date) });
    expect(tx.warehouse_order_lines.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
    expect(tx.audit_logs.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      actor_user_id: volunteerId,
      details: { batch_id: row.batch_id, before_handover: true, volunteer_id: volunteerId },
    }) });
  });

  it('records and replays an unbatched TNV sale delivery assigned to the actor', async () => {
    const { commands, order, tx } = fixture();
    tx.warehouse_batch_orders.findUnique.mockResolvedValue(null);
    await expect(commands.delivered(volunteerId, teamId, orderId, 0, true)).resolves.toEqual({ ok: true });
    await expect(commands.delivered(volunteerId, teamId, orderId, 0, true)).resolves.toEqual({ ok: true });
    expect(order.shipment.status).toBe('DELIVERED');
    expect(tx.warehouse_batch_orders.update).not.toHaveBeenCalled();
    expect(tx.warehouse_order_lines.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('does not allow early confirmation for someone else, another team, a central order, or a legacy batch', async () => {
    const { commands, row, tx } = fixture();
    row.volunteer_id = null;
    row.volunteer_handed_over_at = null;
    await expect(commands.delivered(leaderId, teamId, orderId, 0, true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(commands.delivered(volunteerId, leaderId, orderId, 0, true)).rejects.toBeInstanceOf(ForbiddenException);
    row.status = 'WAITING';
    await expect(commands.delivered(volunteerId, teamId, orderId, 0, true)).rejects.toBeInstanceOf(ConflictException);
    row.status = 'HANDED_OVER';
    row.batch.workflow_version = 1;
    await expect(commands.delivered(volunteerId, teamId, orderId, 0, true)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.orders.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });

  it('rejects stale attempts and does not allow a recorded partial handover as an early delivery', async () => {
    const { commands, order, row, tx } = fixture();
    row.lines[0].volunteer_qty = 1;
    order.delivery_attempts = 2;

    await expect(commands.delivered(volunteerId, teamId, orderId, undefined, true)).rejects.toBeInstanceOf(BadRequestException);
    await expect(commands.delivered(volunteerId, teamId, orderId, 1, true)).rejects.toBeInstanceOf(ConflictException);
    await expect(commands.delivered(volunteerId, teamId, orderId, 2, true)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.orders.update).not.toHaveBeenCalled();
  });

  it('reconciles a delivered order for the original assignee once and keeps delivery intact', async () => {
    const { commands, order, row, tx } = fixture();
    row.volunteer_id = null;
    row.volunteer_handed_over_at = null;
    row.lines[0].volunteer_qty = 0;
    row.lines[0].leader_qty = 2;
    await commands.delivered(volunteerId, teamId, orderId, 0, true);
    const options = { volunteerId, orderIds: [orderId], reconcileDeliveredOrderIds: [orderId] };

    await expect(commands.handover(leaderId, teamId, row.batch_id, {
      volunteerId, orderIds: [orderId],
    })).rejects.toBeInstanceOf(ConflictException);
    await expect(commands.handover(leaderId, teamId, row.batch_id, { ...options, volunteerId: leaderId })).rejects.toBeInstanceOf(ConflictException);
    await expect(commands.handover(leaderId, teamId, row.batch_id, options)).resolves.toEqual({ ok: true });
    await expect(commands.handover(leaderId, teamId, row.batch_id, options)).resolves.toEqual({ ok: true });

    expect(order).toMatchObject({ order_status: 'FULFILLED', shipment: { status: 'DELIVERED', assigned_user_id: volunteerId } });
    expect(tx.shipments.upsert).not.toHaveBeenCalled();
    expect(tx.warehouse_order_lines.update).toHaveBeenCalledTimes(1);
    expect(tx.warehouse_order_lines.update).toHaveBeenCalledWith(expect.objectContaining({
      data: { leader_qty: 0, customer_qty: 2 },
    }));
    expect(tx.warehouse_batch_orders.update.mock.calls[1][0].data).not.toHaveProperty('after_delivery');
    expect(tx.audit_logs.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({
      action: 'TEAM_WAREHOUSE_HANDOVER_VOLUNTEER',
      details: expect.objectContaining({ after_delivery: true, volunteer_id: volunteerId }),
    }) });
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(2);
  });

  it('rejects late handover IDs outside the requested orders before any read or write', async () => {
    const { commands, row, tx } = fixture();
    await expect(commands.handover(leaderId, teamId, row.batch_id, {
      orderIds: [orderId], volunteerId, reconcileDeliveredOrderIds: [leaderId],
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

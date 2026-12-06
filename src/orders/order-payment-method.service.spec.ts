import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OrderPaymentMethodService } from './order-payment-method.service';

const actorId = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const otherId = '881188b2-223b-47f0-b6cd-e416b97aa82d';
const orderId = '5d8f1b81-3ce1-453c-b1c5-bf831933ec93';
const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const input = {
  payment_method: 'CASH',
  expected_payment_method: 'VIETQR',
} as const;

describe('order payment method metadata', () => {
  let service: OrderPaymentMethodService;
  let db: any;
  let order: any;
  let actor: any;
  let membership: any;
  let shipment: any;
  let warehouse: any;

  beforeEach(() => {
    order = {
      id: orderId,
      code: 'QRA123',
      team_id: teamId,
      created_by_user_id: actorId,
      seller_user_id: null,
      payment_method: 'VIETQR',
      payment_status: 'PENDING',
      order_status: 'CREATED',
      stock_restored_at: null,
      deleted_at: null,
      grand_total_vnd: 41000,
      payment_reference: 'An gayquyxtn27 QRA123',
      paid_at: null,
      fulfilled_at: null,
      delivery_attempts: 0,
      items: [{ title_snapshot: 'Món A', quantity: 2, unit_price_vnd: 20500 }],
    };
    actor = { id: actorId, role: 'STAFF' };
    membership = { id: 'member', role: 'STAFF' };
    shipment = { id: 'shipment', assigned_user_id: otherId };
    warehouse = null;
    db = {
      users: { findUnique: jest.fn().mockImplementation(async () => actor) },
      orders: {
        findUnique: jest.fn().mockImplementation(async () => order),
        update: jest
          .fn()
          .mockImplementation(async ({ data }) => Object.assign(order, data)),
      },
      team_members: {
        findFirst: jest.fn().mockImplementation(async () => membership),
      },
      shipments: {
        findUnique: jest.fn().mockImplementation(async () => shipment),
      },
      warehouse_batch_orders: {
        findUnique: jest.fn().mockImplementation(async () => warehouse),
      },
      payments: { create: jest.fn(), update: jest.fn() },
      stock_movements: { create: jest.fn() },
      product_variants: { update: jest.fn() },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockImplementation(async (sql) => {
        const query = sql.join('');
        if (query.includes('FROM users')) return actor ? [actor] : [];
        if (query.includes('FROM team_members'))
          return membership ? [membership] : [];
        if (query.includes('FROM shipments'))
          return shipment ? [{ id: shipment.id }] : [];
        if (query.includes('FROM warehouse_batch_orders'))
          return warehouse ? [{ id: warehouse.id }] : [];
        return order ? [{ id: order.id }] : [];
      }),
    };
    db.$transaction = jest.fn().mockImplementation(async (operation) => {
      const before = structuredClone(order);
      try {
        return await operation(db);
      } catch (error) {
        order = before;
        throw error;
      }
    });
    service = new OrderPaymentMethodService(db as PrismaService);
  });

  afterEach(() => {
    expect(db.payments.create).not.toHaveBeenCalled();
    expect(db.payments.update).not.toHaveBeenCalled();
    expect(db.stock_movements.create).not.toHaveBeenCalled();
    expect(db.product_variants.update).not.toHaveBeenCalled();
  });

  it('returns the stored method and edit capability without writing or locking an order', async () => {
    await expect(service.get(actorId, order.code)).resolves.toEqual({
      payment_method: 'VIETQR',
      can_edit: true,
    });
    expect(db.orders.update).not.toHaveBeenCalled();
    expect(db.audit_logs.create).not.toHaveBeenCalled();
    expect(
      db.$queryRaw.mock.calls.some(([sql]) =>
        sql.join('').includes('FOR UPDATE'),
      ),
    ).toBe(false);
  });

  it('lets a same-team peer view metadata but denies changing it', async () => {
    order.created_by_user_id = otherId;
    await expect(service.get(actorId, order.code)).resolves.toEqual({
      payment_method: 'VIETQR',
      can_edit: false,
    });
    await expect(
      service.update(actorId, order.code, input),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it.each(['created_by_user_id', 'seller_user_id'])(
    'allows the active team %s to relabel',
    async (field) => {
      order.created_by_user_id = null;
      order[field] = actorId;
      const before = structuredClone(order);
      await expect(service.update(actorId, order.code, input)).resolves.toEqual(
        { payment_method: 'CASH', can_edit: true },
      );
      expect(db.orders.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: orderId },
          data: { payment_method: 'CASH' },
        }),
      );
      expect(order).toEqual({ ...before, payment_method: 'CASH' });
      expect(db.audit_logs.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actor_user_id: actorId,
          action: 'ORDER_PAYMENT_METHOD_CHANGED',
          entity: 'ORDER',
          entity_id: orderId,
          details: expect.objectContaining({
            code: 'QRA123',
            before_method: 'VIETQR',
            after_method: 'CASH',
          }),
        }),
      });
    },
  );

  it('uses the current shipment assignee after transfer, not a former assignee', async () => {
    order.created_by_user_id = null;
    shipment.assigned_user_id = actorId;
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: true,
    });
    shipment.assigned_user_id = otherId;
    await expect(
      service.update(actorId, order.code, input),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it('allows the currently assigned shipment volunteer to change the label', async () => {
    order.created_by_user_id = otherId;
    shipment.assigned_user_id = actorId;
    await expect(
      service.update(actorId, order.code, input),
    ).resolves.toMatchObject({ payment_method: 'CASH' });
  });

  it('allows the current warehouse volunteer and handed-over legacy recipient only', async () => {
    order.created_by_user_id = null;
    warehouse = {
      id: 'row',
      volunteer_id: actorId,
      recipient_id: null,
      handed_over_at: null,
      batch: { workflow_version: 2 },
    };
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: true,
    });
    warehouse = {
      ...warehouse,
      volunteer_id: null,
      recipient_id: actorId,
      handed_over_at: new Date(),
    };
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: false,
    });
    warehouse.batch.workflow_version = 1;
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: true,
    });
    warehouse.volunteer_id = otherId;
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: false,
    });
    warehouse.volunteer_id = null;
    warehouse.handed_over_at = null;
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: false,
    });
  });

  it('allows a team manager to help with another team member’s order', async () => {
    order.created_by_user_id = otherId;
    membership.role = 'MANAGER';
    await expect(
      service.update(actorId, order.code, input),
    ).resolves.toMatchObject({ payment_method: 'CASH' });
  });

  it('allows a current database admin without requiring team membership', async () => {
    actor.role = 'ADMIN';
    membership = null;
    order.team_id = null;
    await expect(
      service.update(actorId, order.code, input),
    ).resolves.toMatchObject({ can_edit: true });
  });

  it.each(['get', 'update'] as const)(
    'hides unknown, deleted and outside-team orders from %s',
    async (method) => {
      membership = null;
      const call = () =>
        method === 'get'
          ? service.get(actorId, 'QRA123')
          : service.update(actorId, 'QRA123', input);
      await expect(call()).rejects.toBeInstanceOf(NotFoundException);
      membership = { role: 'STAFF' };
      order.deleted_at = new Date();
      await expect(call()).rejects.toBeInstanceOf(NotFoundException);
      order = null;
      await expect(call()).rejects.toBeInstanceOf(NotFoundException);
      expect(db.orders.update).not.toHaveBeenCalled();
    },
  );

  it('does not grant the creator access after membership is revoked or the team is inactive', async () => {
    membership = null;
    await expect(service.get(actorId, order.code)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.update(actorId, order.code, input),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it('rechecks a current actor role inside the write transaction', async () => {
    actor = null;
    await expect(
      service.update(actorId, order.code, input),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it('keeps former SHIPPER account normalization equivalent to STAFF', async () => {
    actor.role = 'SHIPPER';
    membership.role = 'SHIPPER';
    await expect(
      service.update(actorId, order.code, input),
    ).resolves.toMatchObject({ can_edit: true });
  });

  it.each([
    { order_status: 'CANCELLED' },
    { payment_status: 'REFUNDED' },
    { payment_status: 'FAILED' },
    { stock_restored_at: new Date() },
  ])('returns readonly metadata and blocks closed state %j', async (state) => {
    Object.assign(order, state);
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      can_edit: false,
    });
    await expect(
      service.update(actorId, order.code, input),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.orders.update).not.toHaveBeenCalled();
    expect(db.audit_logs.create).not.toHaveBeenCalled();
  });

  it.each([
    { payment_status: 'SUCCESS', order_status: 'PAID', paid_at: new Date() },
    {
      payment_status: 'PENDING',
      order_status: 'FULFILLED',
      fulfilled_at: new Date(),
    },
    {
      payment_status: 'SUCCESS',
      order_status: 'FULFILLED',
      paid_at: new Date(),
      fulfilled_at: new Date(),
    },
  ])(
    'allows historical labels for %j without changing fulfillment or payment',
    async (state) => {
      Object.assign(order, state);
      const before = structuredClone(order);
      await service.update(actorId, order.code, input);
      expect(order).toEqual({ ...before, payment_method: 'CASH' });
    },
  );

  it('keeps MANUAL_TRANSFER unchanged on read and treats CASH to VIETQR as an explicit relabel', async () => {
    order.payment_method = 'MANUAL_TRANSFER';
    await expect(service.get(actorId, order.code)).resolves.toMatchObject({
      payment_method: 'MANUAL_TRANSFER',
    });
    expect(db.orders.update).not.toHaveBeenCalled();
    await service.update(actorId, order.code, {
      payment_method: 'CASH',
      expected_payment_method: 'MANUAL_TRANSFER',
    });
    await service.update(actorId, order.code, {
      payment_method: 'VIETQR',
      expected_payment_method: 'CASH',
    });
    expect(order.payment_method).toBe('VIETQR');
    expect(db.audit_logs.create).toHaveBeenCalledTimes(2);
  });

  it('does not create another write or audit when retrying the already applied value', async () => {
    await service.update(actorId, order.code, input);
    await expect(
      service.update(actorId, order.code, input),
    ).resolves.toMatchObject({ payment_method: 'CASH' });
    expect(db.orders.update).toHaveBeenCalledTimes(1);
    expect(db.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('rejects stale expected method while returning a safe reload message', async () => {
    order.payment_method = 'MANUAL_TRANSFER';
    await expect(
      service.update(actorId, order.code, input),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        error_code: 'ORDER_PAYMENT_METHOD_CONFLICT',
      }),
    });
    expect(db.orders.update).not.toHaveBeenCalled();
    expect(db.audit_logs.create).not.toHaveBeenCalled();
  });

  it('rolls back the label when the audit cannot be saved', async () => {
    const before = structuredClone(order);
    db.audit_logs.create.mockRejectedValue(new Error('audit unavailable'));
    await expect(service.update(actorId, order.code, input)).rejects.toThrow(
      'audit unavailable',
    );
    expect(order).toEqual(before);
  });

  it('locks the order first and keeps actor, active membership and responsibility stable until commit', async () => {
    order.created_by_user_id = null;
    shipment.assigned_user_id = actorId;
    await service.update(actorId, order.code, input);
    const statements = db.$queryRaw.mock.calls.map(([sql]) => sql.join(''));
    expect(statements[0]).toMatch(/FROM orders.*FOR UPDATE/s);
    expect(statements.some((sql) => /FROM users.*FOR SHARE/s.test(sql))).toBe(
      true,
    );
    const member = statements.find((sql) => sql.includes('FROM team_members'));
    expect(member).toContain('is_active');
    expect(member).toContain('FOR SHARE');
    expect(
      statements.some((sql) => /FROM shipments.*FOR SHARE/s.test(sql)),
    ).toBe(true);
    expect(
      statements.some((sql) =>
        /FROM warehouse_batch_orders.*FOR SHARE/s.test(sql),
      ),
    ).toBe(true);
  });
});

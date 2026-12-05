import { ConflictException, ForbiddenException } from '@nestjs/common';
import { TeamShipmentsService } from './team-shipments.service';
import { TeamOrdersController } from './team-orders.controller';
import { TeamOrderPaymentService } from './team-order-payment.service';
import { TeamOrdersService } from './team-orders.service';

const staff = { id: 'staff-1', role: 'STAFF', full_name: 'Nhân viên Một', phone: '0901' };
const context = { teamIds: ['team-1'], rolesByTeam: { 'team-1': 'STAFF' } };

function fixture() {
  const shipment = { id: 'shipment-1', order_id: 'order-1', status: 'IN_TRANSIT', assigned_user_id: 'staff-2' };
  const order = { id: 'order-1', code: 'IT-1', team_id: 'team-1', created_by_user_id: staff.id, fulfillment_type: 'PICKUP_SCHOOL', payment_status: 'PENDING', order_status: 'FULFILLING', seller_name_snapshot: 'Người bán', shipment };
  const target = { user_id: 'staff-3', team_id: 'team-1', role: 'STAFF', user: { id: 'staff-3', role: 'STAFF', full_name: 'Người nhận việc', phone: '0903' }, team: { is_active: true } };
  const database = {
    warehouse_batch_orders: { findUnique: jest.fn().mockResolvedValue(null) },
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'membership-3' }]),
    orders: { findUnique: jest.fn().mockResolvedValue(order), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    shipments: { create: jest.fn(), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    team_members: { findFirst: jest.fn().mockResolvedValue(target) },
  };
  const prisma = { ...database, $transaction: jest.fn(async (work) => work(database)) };
  return { service: new TeamShipmentsService(prisma as any), prisma, database, order, shipment, target };
}

describe('assignment uses trusted ownership and preserves progress', () => {
  it.each(['creator', 'current assignee', 'manager', 'admin'])('permits the %s to hand over a pickup/public-sale task without resetting IN_TRANSIT', async (actor) => {
    const { service, database, prisma } = fixture();
    const user = actor === 'current assignee' ? { ...staff, id: 'staff-2' } : actor === 'admin' ? { ...staff, id: 'admin-1', role: 'ADMIN' } : staff;
    const teamContext = actor === 'manager' ? { ...context, rolesByTeam: { 'team-1': 'MANAGER' } } : actor === 'admin' ? { teamIds: [], rolesByTeam: {}, isAdmin: true } : context;
    await expect(service.assignOrderToUserAsManager(user, teamContext, 'IT-1', { assigneeUserId: 'staff-3' })).resolves.toEqual({ ok: true });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function));
    expect(database.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ assigned_user_id: 'staff-2', status: 'IN_TRANSIT', order_id: 'order-1' }),
      data: expect.objectContaining({ assigned_user_id: 'staff-3', status: 'IN_TRANSIT' }),
    }));
    expect(database.orders.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'order-1', order_status: { notIn: ['FULFILLED', 'CANCELLED'] } }),
    }));
    expect(database.shipments.update).not.toHaveBeenCalled();
  });

  it('rejects legacy assignment for an order controlled by the team warehouse', async () => {
    const { service, database } = fixture();
    database.warehouse_batch_orders.findUnique.mockResolvedValueOnce({ batch: { workflow_version: 2 } });
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' }))
      .rejects.toMatchObject({ response: { error_code: 'WAREHOUSE_FLOW_REQUIRED' } });
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('denies another staff member in the same team and staff outside the team', async () => {
    const { service, database } = fixture();
    await expect(service.assignOrderToUserAsManager({ ...staff, id: 'stranger' }, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.assignOrderToUserAsManager(staff, { teamIds: ['team-2'], rolesByTeam: { 'team-2': 'STAFF' } }, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it.each(['FULFILLED', 'CANCELLED'])('does not reassign a %s order', async (order_status) => {
    const { service, database, order } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, order_status });
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ConflictException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it.each(['DELIVERED'])('does not reassign a completed %s task', async (status) => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status } });
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ConflictException);
  });

  it.each(['SUCCESS', 'PENDING'])('reassigns a failed attempt to ready state with %s payment while preserving failure history', async (payment_status) => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, payment_status, order_status: 'DELIVERY_FAILED', delivery_attempts: 2, delivery_failed_reason: 'Khách hẹn lại', shipment: { ...shipment, status: 'FAILED' } });
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).resolves.toEqual({ ok: true });
    const orderData = database.orders.updateMany.mock.calls[0][0].data;
    expect(orderData.order_status).toBe(payment_status === 'SUCCESS' ? 'PAID' : 'CREATED');
    expect(orderData).not.toHaveProperty('delivery_attempts');
    expect(orderData).not.toHaveProperty('delivery_failed_reason');
    expect(database.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'FAILED', assigned_user_id: 'staff-2' }),
      data: expect.objectContaining({ status: 'ASSIGNED', assigned_user_id: 'staff-3' }),
    }));
  });

  it.each(['missing', 'admin', 'inactive team', 'invalid membership'])('rejects an ineligible target: %s', async (reason) => {
    const { service, database, target } = fixture();
    database.team_members.findFirst.mockResolvedValue(reason === 'missing' ? null : {
      ...target,
      user: { ...target.user, role: reason === 'admin' ? 'ADMIN' : 'STAFF' },
      role: reason === 'invalid membership' ? 'MEMBER' : 'STAFF',
      team: { is_active: reason !== 'inactive team' },
    });
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('locks target membership, account and active team until assignment commits', async () => {
    const { service, database } = fixture();
    await service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' });
    const [strings, ...parameters] = database.$queryRaw.mock.calls[0];
    const query = strings.join('?').replace(/\s+/g, ' ');
    expect(query).toContain('FOR SHARE OF m, u, t');
    expect(query).toContain("u.role = 'STAFF'");
    expect(query).toContain("m.role IN ('STAFF', 'MANAGER')");
    expect(query).toContain('t.is_active = TRUE');
    expect(parameters).toEqual(['team-1', 'staff-3']);
    expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(database.shipments.updateMany.mock.invocationCallOrder[0]);
  });

  it('does not assign when target eligibility changed before the locking read', async () => {
    const { service, database } = fixture();
    database.$queryRaw.mockResolvedValue([]);
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.orders.updateMany).not.toHaveBeenCalled();
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it.each(['order', 'shipment'])('rejects a concurrent %s change rather than overwriting the new owner/status', async (row) => {
    const { service, database } = fixture();
    database[row === 'order' ? 'orders' : 'shipments'].updateMany.mockResolvedValue({ count: 0 });
    await expect(service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ConflictException);
    if (row === 'order') expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it.each(['self retry', 'handover'])('does not overwrite a payment confirmation during failed %s', async (action) => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, order_status: 'DELIVERY_FAILED', payment_status: 'PENDING', shipment: { ...shipment, status: 'FAILED', assigned_user_id: staff.id } });
    database.orders.updateMany.mockImplementation(async ({ where }) => {
      expect(where.AND).toEqual([{ order_status: 'DELIVERY_FAILED' }, { payment_status: 'PENDING' }]);
      // A payment/order transition no longer matches this observed state.
      return { count: 0 };
    });
    await expect(action === 'self retry'
      ? service.assignSelfToOrder(staff, context, 'IT-1')
      : service.assignOrderToUserAsManager(staff, context, 'IT-1', { assigneeUserId: 'staff-3' })).rejects.toBeInstanceOf(ConflictException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('allows an ADMIN creator to finish their own pickup task without team membership', async () => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, created_by_user_id: 'admin-1', shipment: { ...shipment, assigned_user_id: 'admin-1' } });
    await expect(service.markDelivered({ id: 'admin-1', role: 'ADMIN' }, { teamIds: [], rolesByTeam: {}, isAdmin: true }, 'IT-1')).resolves.toEqual({ ok: true });
    expect(database.orders.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ team_id: 'team-1' }) }));
  });

  it('guards start against a stale terminal order or a reassigned shipment', async () => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, order_status: 'CANCELLED', shipment: { ...shipment, status: 'ASSIGNED', assigned_user_id: staff.id } });
    await expect(service.startDelivery(staff, context, 'IT-1', {})).rejects.toBeInstanceOf(ConflictException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status: 'ASSIGNED', assigned_user_id: staff.id } });
    database.shipments.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.startDelivery(staff, context, 'IT-1', {})).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('team order read permissions', () => {
  it('includes MANAGER and STAFF memberships for list/detail while delete remains STAFF-only', async () => {
    const service = { listOrdersForTeams: jest.fn(), getOrderForTeams: jest.fn(), deleteOrder: jest.fn() };
    const controller = new TeamOrdersController(service as unknown as TeamOrdersService, {} as TeamOrderPaymentService);
    const request = { teamContext: { teamIds: ['staff-team', 'managed-team'], rolesByTeam: { 'staff-team': 'STAFF', 'managed-team': 'MANAGER' } } };
    await controller.listOrders(request, {});
    await controller.getOrder(request, 'IT-1');
    await controller.deleteOrder(request, 'IT-1');
    expect(service.listOrdersForTeams).toHaveBeenCalledWith(['staff-team', 'managed-team'], {}, undefined);
    expect(service.getOrderForTeams).toHaveBeenCalledWith(['staff-team', 'managed-team'], 'IT-1', undefined);
    expect(service.deleteOrder).toHaveBeenCalledWith(['staff-team'], 'IT-1', undefined);
  });
});

describe('self-service assignment transitions', () => {
  it('claims a legacy pickup with no shipment atomically without inventing its creator', async () => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, created_by_user_id: null, shipment: null });
    database.shipments.create.mockResolvedValue({ ...shipment, status: 'PENDING', assigned_user_id: null });
    await expect(service.assignSelfToOrder(staff, context, 'IT-1')).resolves.toEqual({ ok: true });
    expect(database.shipments.create).toHaveBeenCalledWith({ data: { order_id: order.id, status: 'PENDING' } });
    expect(database.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ assigned_user_id: null, status: 'PENDING' }),
      data: expect.objectContaining({ assigned_user_id: staff.id, status: 'ASSIGNED' }),
    }));
    expect(database.orders.updateMany.mock.calls[0][0].data).not.toHaveProperty('created_by_user_id');
  });

  it('does not claim a legacy task after staff membership or team eligibility is removed', async () => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status: 'PENDING', assigned_user_id: null } });
    database.$queryRaw.mockResolvedValue([]);
    await expect(service.assignSelfToOrder(staff, context, 'IT-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.orders.updateMany).not.toHaveBeenCalled();
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('keeps ADMIN self assignment possible without a team membership', async () => {
    const { service, database, order, shipment } = fixture();
    const admin = { ...staff, id: 'admin-1', role: 'ADMIN' };
    database.orders.findUnique.mockResolvedValue({ ...order, created_by_user_id: admin.id, shipment: { ...shipment, status: 'PENDING', assigned_user_id: null } });
    database.$queryRaw.mockResolvedValue([]);
    await expect(service.assignSelfToOrder(admin, { teamIds: [], rolesByTeam: {}, isAdmin: true }, 'IT-1')).resolves.toEqual({ ok: true });
    expect(database.shipments.updateMany.mock.calls[0][0].data.assigned_user_id).toBe(admin.id);
  });

  it('cannot claim another owner, a missing order or an order without a team', async () => {
    const { service, database, order } = fixture();
    await expect(service.assignSelfToOrder(staff, context, 'IT-1')).rejects.toBeInstanceOf(ForbiddenException);
    database.orders.findUnique.mockResolvedValue(null);
    await expect(service.assignSelfToOrder(staff, context, 'IT-1')).rejects.toMatchObject({ status: 404 });
    database.orders.findUnique.mockResolvedValue({ ...order, team_id: null });
    await expect(service.assignSelfToOrder(staff, context, 'IT-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it.each(['SUCCESS', 'PENDING'])('allows the current owner to retry their FAILED task with payment %s', async (payment_status) => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, order_status: 'DELIVERY_FAILED', payment_status, shipment: { ...shipment, status: 'FAILED', assigned_user_id: staff.id } });
    await service.assignSelfToOrder(staff, context, 'IT-1');
    expect(database.orders.updateMany.mock.calls[0][0].data.order_status).toBe(payment_status === 'SUCCESS' ? 'PAID' : 'CREATED');
    expect(database.shipments.updateMany.mock.calls[0][0].data.status).toBe('ASSIGNED');
  });

  it('lets an owner release an unstarted task but never resets an in-progress task', async () => {
    const { service, database, order, shipment } = fixture();
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status: 'ASSIGNED', assigned_user_id: staff.id } });
    await expect(service.unassignSelf(staff, context, 'IT-1')).resolves.toEqual({ ok: true });
    expect(database.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { assigned_user_id: null, assigned_name: null, assigned_phone: null, status: 'PENDING' } }));
    database.shipments.updateMany.mockClear();
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, assigned_user_id: staff.id } });
    await expect(service.unassignSelf(staff, context, 'IT-1')).rejects.toBeInstanceOf(ConflictException);
    expect(database.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('starts only the current assigned task and preserves the supplied pickup ETA', async () => {
    const { service, database, order, shipment } = fixture();
    const pickupEta = new Date('2026-12-04T08:00:00Z');
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status: 'ASSIGNED', assigned_user_id: staff.id } });
    await expect(service.startDelivery(staff, context, 'IT-1', { pickupEta })).resolves.toEqual({ ok: true });
    expect(database.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'IN_TRANSIT', pickup_eta: pickupEta } }));
    database.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status: 'PENDING', assigned_user_id: staff.id } });
    await expect(service.startDelivery(staff, context, 'IT-1', {})).rejects.toBeInstanceOf(ConflictException);
  });

  it('legacy compatibility delegates to the same authenticated reassignment policy', async () => {
    const { service, database } = fixture();
    await expect(service.publicAssignShipper(staff, context, 'IT-1', 'staff-3')).resolves.toEqual({ ok: true });
    expect(database.shipments.updateMany.mock.calls[0][0].data).toMatchObject({ assigned_user_id: 'staff-3', status: 'IN_TRANSIT' });
  });
});

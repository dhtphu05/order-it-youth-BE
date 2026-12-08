import type { PrismaService } from '../../prisma/prisma.service';
import type { OrdersService } from '../../orders/orders.service';
import { TeamOrdersService } from '../../team/team-orders.service';
import { TeamShipmentsService } from '../../team/team-shipments.service';
import { AdminOrdersService } from '../orders/admin-orders.service';
import { teamWarehouseCandidate } from './team-warehouse-command-create';

const actor = { id: 'volunteer-1' };
const team = { teamIds: ['team-1'], rolesByTeam: { 'team-1': 'STAFF' } };
const handedOverV1 = {
  batch_id: 'batch-1',
  batch: { workflow_version: 1 },
  status: 'HANDED_OVER',
  handed_over_at: new Date(),
  recipient_id: actor.id,
};
const waitingV2 = {
  batch_id: 'batch-2',
  batch: { workflow_version: 2, team_id: 'team-1' },
  status: 'HANDED_OVER',
  handed_over_at: new Date(),
  volunteer_handed_over_at: null,
};
const publicOrder = {
  id: 'order-1',
  code: 'OIY-1',
  team_id: 'team-1',
  seller_name_snapshot: 'TNV',
  order_status: 'PAID',
  payment_status: 'SUCCESS',
  items: [],
  shipment: {
    id: 'shipment-1',
    status: 'ASSIGNED',
    assigned_user_id: actor.id,
  },
  warehouse_batch_order: null,
};

function fixture(overrides: Record<string, unknown> = {}) {
  const order = { ...publicOrder, ...overrides };
  const db = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: actor.id }]),
    orders: {
      findUnique: jest.fn().mockResolvedValue(order),
      findMany: jest.fn().mockResolvedValue([order]),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _count: 1, _sum: { grand_total_vnd: 100000 } }),
      update: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    warehouse_batch_orders: {
      findUnique: jest.fn().mockResolvedValue(order.warehouse_batch_order),
    },
    shipments: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    audit_logs: { create: jest.fn() },
    $transaction: jest.fn(
      async (operation: ((tx: unknown) => unknown) | Promise<unknown>[]) =>
        typeof operation === 'function'
          ? operation(db)
          : Promise.all(operation),
    ),
  };
  const prisma = db as unknown as PrismaService;
  return {
    db,
    shipments: new TeamShipmentsService(prisma),
    teamOrders: new TeamOrdersService(prisma),
    adminOrders: new AdminOrdersService(prisma, {} as OrdersService),
  };
}

const blocked = {
  response: expect.objectContaining({ error_code: 'WAREHOUSE_FLOW_REQUIRED' }),
};

describe('legacy delivery gate for public volunteer orders', () => {
  it('rejects a direct TNV start for a public order whose warehouse handoff is missing', async () => {
    const { shipments, db } = fixture();
    await expect(
      shipments.startDelivery(actor, team, publicOrder.code, {}),
    ).rejects.toMatchObject(blocked);
    expect(db.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('keeps the same gate when an admin starts a paid public order outside the warehouse', async () => {
    const { adminOrders, db } = fixture();
    await expect(
      adminOrders.startFulfilment(publicOrder.code, {}),
    ).rejects.toMatchObject(blocked);
    expect(db.orders.update).not.toHaveBeenCalled();
    expect(db.audit_logs.create).not.toHaveBeenCalled();
  });

  it('requires warehouse handoff before admin retry after failing a grandfathered attempt', async () => {
    const { adminOrders, db } = fixture({
      order_status: 'DELIVERY_FAILED',
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await expect(
      adminOrders.retryFulfilment(publicOrder.code, {}),
    ).rejects.toMatchObject(blocked);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it('rejects a public shipment in flight without handover even when the assigned TNV reports success', async () => {
    const { shipments, db } = fixture({
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await expect(
      shipments.markDelivered(actor, team, publicOrder.code),
    ).rejects.toMatchObject(blocked);
    expect(db.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('rejects admin completion of a public order already in flight without handover', async () => {
    const { adminOrders, db } = fixture({
      order_status: 'FULFILLING',
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await expect(
      adminOrders.completeFulfilment(publicOrder.code, {}),
    ).rejects.toMatchObject(blocked);
    expect(db.shipments.updateMany).not.toHaveBeenCalled();
    expect(db.orders.update).not.toHaveBeenCalled();
    expect(db.audit_logs.create).not.toHaveBeenCalled();
  });

  it('still lets TNV report a failed legacy attempt so the order can return to the warehouse flow', async () => {
    const { shipments, db } = fixture({
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await expect(
      shipments.markFailed(actor, team, publicOrder.code, { reason: 'Khách hẹn lại' }),
    ).resolves.toEqual({ ok: true });
    expect(db.shipments.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } }),
    );
  });

  it.each([
    ['a recorded V1 handoff', { warehouse_batch_order: handedOverV1 }],
    ['an order outside the TNV warehouse flow', { seller_name_snapshot: null }],
  ])('keeps successful completion available for %s', async (_label, handover) => {
    const { shipments, adminOrders, db } = fixture({
      ...handover,
      order_status: 'FULFILLING',
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await expect(shipments.markDelivered(actor, team, publicOrder.code)).resolves.toEqual({ ok: true });
    await expect(adminOrders.completeFulfilment(publicOrder.code, {})).resolves.toBeDefined();
    expect(db.shipments.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'DELIVERED' }) }),
    );
  });

  it('permits starting a public v1 order with a recorded physical handoff', async () => {
    const { shipments } = fixture({ warehouse_batch_order: handedOverV1 });
    await expect(
      shipments.startDelivery(actor, team, publicOrder.code, {}),
    ).resolves.toEqual({ ok: true });
  });

  it('keeps normal pre-warehouse assignment available for public orders', async () => {
    const { shipments } = fixture({
      shipment: {
        ...publicOrder.shipment,
        status: 'PENDING',
        assigned_user_id: null,
      },
    });
    await expect(
      shipments.assignSelfToOrder(
        actor,
        { teamIds: [], rolesByTeam: {}, isAdmin: true },
        publicOrder.code,
      ),
    ).resolves.toEqual({ ok: true });
  });

  it('does not allow a legacy endpoint to deliver a V2 order even if old shipment is in flight', async () => {
    const { shipments, db } = fixture({
      warehouse_batch_order: waitingV2,
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await expect(
      shipments.markDelivered(actor, team, publicOrder.code),
    ).rejects.toMatchObject(blocked);
    expect(db.shipments.updateMany).not.toHaveBeenCalled();
  });

  it('clears the in-flight shipment status when an admin records the current public attempt as failed', async () => {
    const { adminOrders, db } = fixture({
      order_status: 'FULFILLING',
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    await adminOrders.failFulfilment(publicOrder.code, {
      reason_code: 'OTHER',
    });
    expect(db.shipments.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ order_id: publicOrder.id }),
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });

  it('keeps an active public admin delivery out of a new central-warehouse batch', () => {
    expect(teamWarehouseCandidate('team-1').AND).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          NOT: expect.objectContaining({ order_status: 'FULFILLING' }),
        }),
      ]),
    );
  });
});

describe('independent delivery display for team and admin', () => {
  it('blocks only legacy completion in the read model while a public order still lacks handover', async () => {
    const { teamOrders, adminOrders } = fixture({
      shipment: { ...publicOrder.shipment, status: 'IN_TRANSIT' },
    });
    const display = {
      delivery_status: 'IN_TRANSIT',
      legacy_delivery_blocked: false,
      legacy_completion_blocked: true,
      warehouse_phase: 'NOT_BATCHED',
    };
    await expect(teamOrders.getOrderForTeams(['team-1'], publicOrder.code)).resolves.toMatchObject(display);
    await expect(adminOrders.list({ page: 1, limit: 20 })).resolves.toMatchObject({ data: [display] });
  });

  it('shows waiting for warehouse handover even when the public order is assigned and paid', async () => {
    const { teamOrders, adminOrders } = fixture();
    const display = {
      delivery_status: 'WAITING_HANDOVER',
      legacy_delivery_blocked: true,
      warehouse_phase: 'NOT_BATCHED',
      payment_status: 'SUCCESS',
    };
    await expect(
      teamOrders.getOrderForTeams(['team-1'], publicOrder.code),
    ).resolves.toMatchObject(display);
    await expect(
      adminOrders.list({ page: 1, limit: 20 }),
    ).resolves.toMatchObject({ data: [display] });
  });

  it.each([
    ['ASSIGNED', 2, 2, 'READY'],
    ['IN_TRANSIT', 2, 2, 'IN_TRANSIT'],
    ['ASSIGNED', 2, 1, 'WAITING_HANDOVER'],
    ['ASSIGNED', 0, 0, 'WAITING_HANDOVER'],
    ['PENDING', 2, 2, 'WAITING_HANDOVER'],
  ])(
    'projects shipment %s with %i goods ordered and %i handed over as %s',
    async (shipStatus, quantity, handedOver, deliveryStatus) => {
      const { teamOrders } = fixture({
        shipment: { ...publicOrder.shipment, status: shipStatus },
        warehouse_batch_order: {
          ...waitingV2,
          volunteer_id: actor.id,
          volunteer_handed_over_at: new Date(),
          lines: [{ quantity, volunteer_qty: handedOver }],
        },
      });
      await expect(
        teamOrders.getOrderForTeams(['team-1'], publicOrder.code),
      ).resolves.toMatchObject({
        delivery_status: deliveryStatus,
        legacy_delivery_blocked: true,
      });
    },
  );

  it('displays an active V1 admin retry when the legacy shipment still records the prior failure', async () => {
    const { teamOrders } = fixture({
      order_status: 'FULFILLING',
      shipment: { ...publicOrder.shipment, status: 'FAILED' },
      warehouse_batch_order: handedOverV1,
    });
    await expect(
      teamOrders.getOrderForTeams(['team-1'], publicOrder.code),
    ).resolves.toMatchObject({
      delivery_status: 'IN_TRANSIT',
      legacy_delivery_blocked: false,
    });
  });

  it('shows that TNV still holds the goods after a failed V2 delivery', async () => {
    const { teamOrders } = fixture({
      order_status: 'DELIVERY_FAILED',
      payment_status: 'PENDING',
      warehouse_batch_order: {
        ...waitingV2,
        volunteer_handed_over_at: new Date(),
      },
    });
    await expect(
      teamOrders.getOrderForTeams(['team-1'], publicOrder.code),
    ).resolves.toMatchObject({
      delivery_status: 'FAILED',
      warehouse_phase: 'AT_VOLUNTEER',
      warehouse_workflow_version: 2,
      warehouse_batch_id: 'batch-2',
      payment_status: 'PENDING',
    });
  });
});

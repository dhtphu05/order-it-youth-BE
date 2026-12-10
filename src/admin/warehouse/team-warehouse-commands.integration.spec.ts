import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { TeamOrderPaymentService } from '../../team/team-order-payment.service';
import { TeamShipmentsService } from '../../team/team-shipments.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { AdminStatisticsService } from '../statistics/admin-statistics.service';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';

const warehouseDatabase = process.env.TEAM_WAREHOUSE_TEST_DATABASE_URL;
const describeWarehouse = warehouseDatabase ? describe : describe.skip;

describeWarehouse('team warehouse on migrated PostgreSQL', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: warehouseDatabase });
  });

  afterAll(async () => prisma?.$disconnect());

  it('reconciles signed TNV quantities by SKU across historical, early and confirmed deliveries', async () => {
    const suffix = randomUUID().slice(0, 8);
    const createUser = (label: string, role: 'ADMIN' | 'STAFF' = 'STAFF') => prisma.users.create({
      data: { full_name: label, email: `${label}-${suffix}@example.invalid`, password_hash: 'integration-fixture', role },
    });
    const [team, admin, leader, volunteer] = await Promise.all([
      prisma.teams.create({ data: { name: 'Signed holdings team', code: `holdings-${suffix}` } }),
      createUser('Admin', 'ADMIN'),
      createUser('Leader'),
      createUser('Volunteer'),
    ]);
    await prisma.team_members.createMany({ data: [
      { team_id: team.id, user_id: leader.id, role: 'MANAGER' },
      { team_id: team.id, user_id: volunteer.id, role: 'STAFF' },
    ] });
    const product = await prisma.products.create({ data: { name: 'Holding item' } });
    const [main, missing] = await Promise.all(['primary', 'missing'].map(label =>
      prisma.product_variants.create({ data: {
        product_id: product.id,
        sku: `${label}-${suffix}`,
        option1: label,
        stock: 100,
        price_vnd: 10000,
      } }),
    ));
    const seedOrder = (tag: string, pieces: { id: string; quantity: number }[], historical = false) =>
      prisma.orders.create({ data: {
        code: `${suffix}-${tag}`,
        team_id: team.id,
        seller_user_id: volunteer.id,
        order_title: 'Holding items',
        full_name: 'Test customer',
        phone: '0000000000',
        fulfillment_type: 'DELIVERY',
        grand_total_vnd: pieces.reduce((total, item) => total + 10000 * item.quantity, 0),
        order_status: historical ? 'FULFILLED' : 'CREATED',
        ...(historical && { fulfilled_at: new Date() }),
        shipment: { create: {
          status: historical ? 'DELIVERED' : 'ASSIGNED',
          assigned_user_id: volunteer.id,
          ...(historical && { delivered_at: new Date() }),
        } },
        items: { create: pieces.map(({ id, quantity }) => ({
          variant_id: id, quantity, title_snapshot: 'Holding item',
        })) },
      } });
    const [historical, unbatched, late, received] = await Promise.all([
      seedOrder('historical', [{ id: main.id, quantity: 3 }, { id: missing.id, quantity: 1 }], true),
      seedOrder('unbatched', [{ id: main.id, quantity: 1 }]),
      seedOrder('late', [{ id: main.id, quantity: 2 }]),
      seedOrder('received', [{ id: main.id, quantity: 9 }]),
    ]);
    const commands = new TeamWarehouseCommands(prisma as PrismaService);
    const reads = new TeamWarehouseReadService(prisma as PrismaService);
    const holdings = () => reads.volunteerHoldings(leader.id, {
      teamId: team.id, volunteerId: volunteer.id,
    });
    const balances = async () => {
      const result = await holdings();
      return {
        primary: result.items.find(item => item.variantId === main.id)?.balance,
        missing: result.items.find(item => item.variantId === missing.id)?.balance,
        held: result.heldQuantity,
        deficit: result.deficitQuantity,
      };
    };
    expect(await balances()).toEqual({ primary: -3, missing: -1, held: 0, deficit: 4 });
    expect((await holdings()).items).toContainEqual(expect.objectContaining({
      variantId: main.id, pendingOrders: [{ code: historical.code, quantity: 3 }],
    }));
    const deliveryQueue = () => reads.mine({ teamId: team.id, focus: 'DELIVERY', page: 1, limit: 10 }, volunteer.id);
    await expect(deliveryQueue()).resolves.toMatchObject({
      total: 3,
      data: expect.arrayContaining([
        expect.objectContaining({ id: unbatched.id, canRecordDeliveryBeforeHandover: true }),
      ]),
    });
    const orderIds = [late.id, received.id];
    const batch = await commands.create(admin.id, {
      teamId: team.id, leaderId: leader.id, name: 'Receipt test', orderIds,
    });
    await expect(deliveryQueue()).resolves.toMatchObject({
      total: 3,
      data: expect.arrayContaining([
        expect.objectContaining({ id: late.id, phase: 'AT_CENTRAL', canRecordDeliveryBeforeHandover: true }),
      ]),
    });
    await commands.reportDeliveryFailure(volunteer.id, team.id, late.id, {
      reason: 'Khách hẹn giao lại', expectedDeliveryAttempts: 0,
    });
    await expect(deliveryQueue()).resolves.toMatchObject({
      total: 3,
      data: expect.arrayContaining([
        expect.objectContaining({ id: late.id, deliveryStatus: 'FAILED', canRetryDelivery: true }),
      ]),
    });
    await commands.retryDelivery(volunteer.id, team.id, late.id, 1);
    await commands.delivered(volunteer.id, team.id, late.id, 1, true);
    expect(await balances()).toEqual({ primary: -5, missing: -1, held: 0, deficit: 6 });
    await expect(reads.batch(batch.id)).resolves.toMatchObject({
      atCentral: 2, delivered: 1,
      pickList: [{ variantId: main.id, quantity: 11, centralRemaining: 11 }],
    });
    await commands.adminDispatch(admin.id, batch.id, { action: 'DISPATCH', orderIds });
    const handover = { orderIds, volunteerId: volunteer.id, reconcileDeliveredOrderIds: [late.id] };
    await commands.handover(leader.id, team.id, batch.id, handover);
    await commands.handover(leader.id, team.id, batch.id, handover);
    expect(await balances()).toEqual({ primary: 6, missing: -1, held: 6, deficit: 1 });
    await expect(prisma.orders.findUnique({
      where: { id: late.id }, include: { shipment: true, warehouse_batch_order: { include: { lines: true } } },
    })).resolves.toMatchObject({
      order_status: 'FULFILLED',
      payment_status: 'PENDING',
      shipment: { status: 'DELIVERED' },
      warehouse_batch_order: { lines: [{ leader_qty: 0, volunteer_qty: 0, customer_qty: 2 }] },
    });

    await commands.delivered(volunteer.id, team.id, unbatched.id, 0, true);
    await commands.delivered(volunteer.id, team.id, unbatched.id, 0, true);
    expect(await balances()).toEqual({ primary: 5, missing: -1, held: 5, deficit: 1 });
    await expect(deliveryQueue()).resolves.toMatchObject({ total: 1 });
    await commands.delivered(volunteer.id, team.id, received.id, 0);
    expect(await balances()).toEqual({ primary: -4, missing: -1, held: 0, deficit: 5 });

    const filters = { q: historical.code, from: historical.created_at.toISOString(), to: historical.created_at.toISOString() };
    await expect(reads.candidates({ ...filters, teamId: team.id, page: 1, limit: 10 })).resolves.toMatchObject({
      total: 1, data: [{ code: historical.code, delivered: true }],
    });
    const lateBatch = await commands.create(admin.id, {
      teamId: team.id, leaderId: leader.id, name: 'Historical intake',
      selection: { mode: 'ALL', requestId: randomUUID(), filters, expectedCount: 1, excludedOrderIds: [] },
    });
    await expect(reads.batch(lateBatch.id)).resolves.toMatchObject({
      totalOrders: 1, delivered: 1, atCentral: 1,
      orders: [{ code: historical.code, deliveryStatus: 'DELIVERED', dispatchStatus: 'WAITING' }],
      pickList: expect.arrayContaining([
        expect.objectContaining({ variantId: main.id, quantity: 3, centralRemaining: 3 }),
        expect.objectContaining({ variantId: missing.id, quantity: 1, centralRemaining: 1 }),
      ]),
    });
    expect(await balances()).toEqual({ primary: -4, missing: -1, held: 0, deficit: 5 });
    await commands.adminDispatch(admin.id, lateBatch.id, { action: 'DISPATCH', orderIds: [historical.id] });
    await expect(reads.batch(lateBatch.id)).resolves.toMatchObject({ atCentral: 0, atLeader: 1, delivered: 1 });
    const reconcile = { orderIds: [historical.id], volunteerId: volunteer.id, reconcileDeliveredOrderIds: [historical.id] };
    await commands.handover(leader.id, team.id, lateBatch.id, reconcile);
    await commands.handover(leader.id, team.id, lateBatch.id, reconcile);
    expect(await balances()).toEqual({ primary: -1, missing: undefined, held: 0, deficit: 1 });
    await expect(prisma.orders.findUnique({ where: { id: historical.id }, include: { shipment: true } })).resolves.toMatchObject({
      order_status: 'FULFILLED', fulfilled_at: historical.fulfilled_at,
      shipment: { status: 'DELIVERED', assigned_user_id: volunteer.id },
    });

    const completedOutsideVolunteers = await seedOrder('direct', [{ id: main.id, quantity: 2 }], true);
    await prisma.orders.update({ where: { id: completedOutsideVolunteers.id }, data: {
      shipment: { update: { assigned_user_id: admin.id } },
    } });
    const directBatch = await commands.create(admin.id, {
      teamId: team.id, leaderId: leader.id, name: 'Direct delivery already recorded', orderIds: [completedOutsideVolunteers.id],
    });
    await expect(reads.batch(directBatch.id)).resolves.toMatchObject({
      delivered: 1, atCentral: 0, atLeader: 0,
      pickList: [{ variantId: main.id, quantity: 2, centralRequired: 0, centralRemaining: 0 }],
    });
    expect(await balances()).toEqual({ primary: -1, missing: undefined, held: 0, deficit: 1 });
  }, 20000);

  it('keeps in-transit and delivered orders in the warehouse totals alongside sales', async () => {
    const suffix = randomUUID().slice(0, 8);
    const [team, volunteer, product, leader] = await Promise.all([
      prisma.teams.create({
        data: { name: 'Shipping test team', code: `shipping-${suffix}` },
      }),
      prisma.users.create({
        data: {
          full_name: 'Test volunteer',
          email: `shipping-${suffix}@example.invalid`,
          password_hash: 'integration-fixture',
          role: 'STAFF',
        },
      }),
      prisma.products.create({ data: { name: 'Shipping test item' } }),
      prisma.users.create({ data: {
        full_name: 'Shipping test lead', email: `shipping-leader-${suffix}@example.invalid`, password_hash: 'integration-fixture', role: 'STAFF',
      } }),
    ]);
    const variant = await prisma.product_variants.create({
      data: {
        product_id: product.id,
        sku: `shipping-${suffix}`,
        stock: 10,
        price_vnd: 10000,
      },
    });
    await prisma.team_members.createMany({
      data: [
        { team_id: team.id, user_id: volunteer.id, role: 'STAFF' },
        { team_id: team.id, user_id: leader.id, role: 'MANAGER' },
      ],
    });
    const paidOrders = await Promise.all(
      [2, 1, 1, 1, 1, 2, 2, 1].map((quantity, index) =>
        prisma.orders.create({
          data: {
            code: `${suffix}-shipping-${index}`,
            team_id: team.id,
            seller_user_id: volunteer.id,
            quantity,
            order_title: product.name,
            full_name: 'Test customer',
            phone: '0000000000',
            fulfillment_type: 'DELIVERY',
            payment_status: 'SUCCESS',
            order_status: 'PAID',
            grand_total_vnd: variant.price_vnd * quantity,
            items: {
              create: {
                variant_id: variant.id,
                title_snapshot: product.name,
                quantity,
              },
            },
            shipment: {
              create: { status: 'ASSIGNED', assigned_user_id: volunteer.id },
            },
          },
        }),
      ),
    );
    const [waiting, ...shipping] = paidOrders;
    const delivered = shipping[shipping.length - 1];
    const database = prisma as PrismaService;
    const reads = new TeamWarehouseReadService(database);
    const deliveries = new TeamShipmentsService(database);
    const stats = new AdminStatisticsService(database);
    const teamContext = {
      teamIds: [team.id],
      rolesByTeam: { [team.id]: 'STAFF' },
    };

    await expect(reads.preview({ teamId: team.id })).resolves.toMatchObject({
      totalOrders: 8,
      items: [{ variantId: variant.id, quantity: 11, centralRequired: 11 }],
    });
    await expect(
      deliveries.startDelivery(volunteer, teamContext, waiting.code, {}),
    ).rejects.toMatchObject({
      response: { error_code: 'WAREHOUSE_FLOW_REQUIRED' },
    });
    // Recreate historical rows from before the warehouse handover became mandatory.
    await prisma.shipments.updateMany({
      where: { order_id: { in: shipping.slice(0, -1).map(({ id }) => id) } },
      data: { status: 'IN_TRANSIT' },
    });
    const deliveredAt = new Date();
    await prisma.orders.update({
      where: { id: delivered.id },
      data: {
        order_status: 'FULFILLED',
        fulfilled_at: deliveredAt,
        shipment: { update: { status: 'DELIVERED', delivered_at: deliveredAt } },
      },
    });

    const [failed] = shipping;
    await expect(
      deliveries.markDelivered(volunteer, teamContext, failed.code),
    ).rejects.toMatchObject({
      response: { error_code: 'WAREHOUSE_FLOW_REQUIRED' },
    });
    await expect(
      prisma.orders.findUnique({
        where: { id: failed.id },
        include: { shipment: true },
      }),
    ).resolves.toMatchObject({
      order_status: 'PAID',
      fulfilled_at: null,
      shipment: { status: 'IN_TRANSIT', delivered_at: null },
    });

    const inTransit = await prisma.orders.findMany({
      where: { team_id: team.id, shipment: { status: 'IN_TRANSIT' } },
      select: { order_status: true, payment_status: true, quantity: true },
    });
    expect(inTransit).toHaveLength(6);
    expect(inTransit.reduce((total, order) => total + order.quantity, 0)).toBe(
      8,
    );
    expect(inTransit).toEqual(
      inTransit.map(({ quantity }) => ({
        order_status: 'PAID',
        payment_status: 'SUCCESS',
        quantity,
      })),
    );

    const [candidatePage, preview, sales] = await Promise.all([
      reads.candidates({ teamId: team.id, page: 1, limit: 20 }),
      reads.preview({ teamId: team.id }),
      stats.getItemSales({ teamId: team.id }),
    ]);
    expect(candidatePage).toMatchObject({
      total: 8,
      data: expect.arrayContaining([
        expect.objectContaining({ id: waiting.id, paymentStatus: 'SUCCESS', delivered: false }),
        expect.objectContaining({ id: failed.id, delivered: false }),
        expect.objectContaining({ id: delivered.id, delivered: true }),
      ]),
    });
    expect(preview).toMatchObject({
      totalOrders: 8,
      paidOrders: 8,
      items: [{ variantId: variant.id, quantity: 11, centralRequired: 11 }],
    });
    expect(sales.items).toMatchObject([
      { id: `variant:${variant.id}`, paidQuantity: 11, totalQuantity: 11 },
    ]);
    expect(sales.items[0].totalQuantity).toBe(preview.items[0].quantity);

    await deliveries.markFailed(volunteer, teamContext, failed.code, {
      reason: 'Khách hẹn giao lại',
    });
    await expect(reads.preview({ teamId: team.id })).resolves.toMatchObject({
      totalOrders: 8,
      items: [{ variantId: variant.id, quantity: 11, centralRequired: 11 }],
    });
    await expect(
      deliveries.markDelivered(volunteer, teamContext, failed.code),
    ).rejects.toMatchObject({ status: 409 });

    const commands = new TeamWarehouseCommands(database);
    const inFlightOrder = shipping[1];
    const batch = await commands.create(leader.id, {
      teamId: team.id, leaderId: leader.id, name: 'Intake with delivery in transit', orderIds: [inFlightOrder.id],
    });
    await expect(reads.batch(batch.id)).resolves.toMatchObject({
      orders: [{ deliveryStatus: 'IN_TRANSIT', dispatchStatus: 'WAITING' }],
    });
    await commands.reportDeliveryFailure(volunteer.id, team.id, inFlightOrder.id, {
      reason: 'Khách hẹn giao lại', expectedDeliveryAttempts: 0,
    });
    await commands.retryDelivery(volunteer.id, team.id, inFlightOrder.id, 1);
    await commands.delivered(volunteer.id, team.id, inFlightOrder.id, 1, true);
    await expect(reads.batch(batch.id)).resolves.toMatchObject({
      orders: [{ deliveryStatus: 'DELIVERED', dispatchStatus: 'WAITING', deliveryAttempts: 1 }],
    });
  }, 20000);

  it('balances stock through an old batch transfer, handovers, partial recovery, and next batch', async () => {
    const suffix = randomUUID().slice(0, 8);
    const createUser = (name: string, role: 'ADMIN' | 'STAFF' = 'STAFF') =>
      prisma.users.create({
        data: {
          full_name: name,
          email: `${name}-${suffix}@example.invalid`,
          password_hash: 'integration-fixture',
          role,
        },
      });
    const [admin, leader, volunteer, anotherLeader] = await Promise.all([
      createUser('Admin', 'ADMIN'),
      createUser('Leader'),
      createUser('Seller'),
      createUser('Other'),
    ]);
    const team = await prisma.teams.create({
      data: { name: 'Testing team', code: `testing-${suffix}` },
    });
    await prisma.team_members.createMany({
      data: [
        { team_id: team.id, user_id: leader.id, role: 'MANAGER' },
        { team_id: team.id, user_id: anotherLeader.id, role: 'MANAGER' },
        { team_id: team.id, user_id: volunteer.id, role: 'STAFF' },
      ],
    });
    const product = await prisma.products.create({
      data: { name: 'Testing book' },
    });
    const variant = await prisma.product_variants.create({
      data: {
        product_id: product.id,
        sku: `testing-${suffix}`,
        stock: 100,
        price_vnd: 10000,
      },
    });
    const orders = new TeamWarehouseCommands(prisma as PrismaService);
    const reads = new TeamWarehouseReadService(prisma as PrismaService);
    const stock = async () => {
      const record = await prisma.product_variants.findUniqueOrThrow({
        where: { id: variant.id },
      });
      return record.stock;
    };
    const held = async (orderId: string) => {
      const row = await prisma.warehouse_batch_orders.findUniqueOrThrow({
        where: { order_id: orderId },
        include: { lines: true, order: true },
      });
      return row;
    };
    const reserveOrder = (tag: string, quantity: number) =>
      prisma.$transaction(async (tx) => {
        await tx.product_variants.update({
          where: { id: variant.id },
          data: { stock: { decrement: quantity } },
        });
        return tx.orders.create({
          data: {
            code: `${suffix}-${tag}`,
            quantity,
            team_id: team.id,
            seller_user_id: volunteer.id,
            order_title: 'Testing book',
            full_name: 'Test customer',
            phone: '0000000000',
            grand_total_vnd: 10000 * quantity,
            items: {
              create: {
                quantity,
                variant_id: variant.id,
                title_snapshot: 'Testing book',
              },
            },
          },
        });
      });
    const original = await reserveOrder('bom', 5);
    const legacy = await prisma.warehouse_batches.create({
      data: {
        name: 'Legacy batch',
        created_by_user_id: admin.id,
        orders: {
          create: {
            order_id: original.id,
            code: original.code,
            customer_name: original.full_name,
            payment_status: 'PENDING',
            items: [],
            status: 'NEEDS_STOCK',
          },
        },
      },
      include: { orders: true },
    });
    const batch = await orders.create(admin.id, {
      name: 'New batch',
      teamId: team.id,
      leaderId: leader.id,
      orderIds: [original.id],
    });
    expect(
      await prisma.warehouse_batch_orders.findUnique({
        where: { id: legacy.orders[0].id },
      }),
    ).toMatchObject({ order_id: null, legacy_moved_to_batch_id: batch.id });
    const oldDispatch = {
      orderIds: [original.id],
      action: 'DISPATCH' as const,
    };
    await expect(
      orders.adminDispatch(admin.id, batch.id, oldDispatch),
    ).rejects.toThrow('chờ bổ sung');
    await orders.adminDispatch(admin.id, batch.id, {
      ...oldDispatch,
      action: 'READY',
    });
    await orders.adminDispatch(admin.id, batch.id, oldDispatch);
    await orders.adminDispatch(admin.id, batch.id, oldDispatch);
    await expect(
      orders.handover(anotherLeader.id, team.id, batch.id, {
        orderIds: [original.id],
        volunteerId: volunteer.id,
      }),
    ).rejects.toThrow('trưởng nhóm khác');
    await orders.handover(leader.id, team.id, batch.id, {
      orderIds: [original.id],
      volunteerId: volunteer.id,
    });
    expect((await held(original.id)).lines[0]).toMatchObject({
      leader_qty: 0,
      volunteer_qty: 5,
    });
    await orders.cancelBomb(leader.id, team.id, original.id, {
      reason: 'Khách từ chối nhận',
    });
    expect(await stock()).toBe(95);
    expect((await held(original.id)).order?.order_status).toBe('CANCELLED');

    const firstRecovery = {
      items: [{ variantId: variant.id, good: 2, damaged: 1 }],
      requestId: randomUUID(),
    };
    await orders.recover(leader.id, team.id, original.id, firstRecovery);
    await orders.recover(leader.id, team.id, original.id, firstRecovery);
    await expect(
      orders.recover(leader.id, team.id, original.id, {
        ...firstRecovery,
        items: [{ variantId: variant.id, good: 1, damaged: 0 }],
      }),
    ).rejects.toThrow('số lượng khác');
    expect((await held(original.id)).lines[0]).toMatchObject({
      volunteer_qty: 2,
      recovered_good_qty: 2,
      recovered_damaged_qty: 1,
    });
    const recoveryStock = await reads.stock({
      teamId: team.id,
      leaderId: leader.id,
    });
    expect(recoveryStock.data[0]).toMatchObject({
      available: 2,
      atVolunteer: 2,
      pendingRecovery: 2,
      damaged: 1,
    });
    const recoveryOrders = await reads.orders(
      {
        teamId: team.id,
        page: 1,
        limit: 20,
        pendingRecovery: true,
      },
      leader.id,
    );
    expect(recoveryOrders.data[0]).toMatchObject({
      id: original.id,
      canRecover: true,
      items: [{ recoverableQty: 2 }],
    });

    const next = await reserveOrder('fulfilled', 4);
    const nextInput = {
      name: 'Reuse stock',
      teamId: team.id,
      leaderId: leader.id,
      orderIds: [next.id],
    };
    await prisma.orders.create({
      data: {
        code: `${suffix}-archived`,
        team_id: team.id,
        order_title: 'Testing book',
        full_name: 'Test customer',
        phone: '0000000001',
        deleted_at: new Date(),
      },
    });
    const preview = await reads.preview({
      teamId: team.id,
      leaders: [{ teamId: team.id, leaderId: leader.id }],
    });
    expect(preview).toMatchObject({
      totalOrders: 1,
      pendingOrders: 1,
      items: [
        {
          variantId: variant.id,
          quantity: 4,
          teamSupply: 2,
          centralRequired: 2,
        },
      ],
      teams: [{ teamId: team.id, invalidOrderCodes: [] }],
    });
    expect(await stock()).toBe(91);
    expect(
      (await reads.stock({ teamId: team.id, leaderId: leader.id })).data[0]
        .available,
    ).toBe(2);

    const [reuse, replay] = await Promise.all([
      orders.create(admin.id, nextInput),
      orders.create(admin.id, nextInput),
    ]);
    expect(replay.id).toBe(reuse.id);
    expect((await held(next.id)).lines[0]).toMatchObject({
      central_qty: 2,
      leader_qty: 2,
      team_allocated_qty: 2,
    });
    const batchPick = (await reads.batch(reuse.id)).pickList;
    expect(batchPick).toMatchObject(preview.items);
    expect((await reads.preview({ teamId: team.id })).totalOrders).toBe(0);
    expect(await stock()).toBe(93);
    await orders.adminDispatch(admin.id, reuse.id, {
      orderIds: [next.id],
      action: 'DISPATCH',
    });
    await orders.handover(leader.id, team.id, reuse.id, {
      orderIds: [next.id],
      volunteerId: volunteer.id,
    });
    await expect(orders.delivered(leader.id, team.id, next.id)).rejects.toThrow(
      'bàn giao cho mình',
    );
    await orders.delivered(volunteer.id, team.id, next.id);
    expect((await held(next.id)).order).toMatchObject({
      order_status: 'FULFILLED',
      payment_status: 'PENDING',
    });
    expect((await held(next.id)).lines[0]).toMatchObject({
      volunteer_qty: 0,
      customer_qty: 4,
    });
    const pendingPayments = await reads.mine(
      {
        teamId: team.id,
        page: 1,
        limit: 20,
        focus: 'PAYMENT',
      },
      volunteer.id,
    );
    expect(pendingPayments.data[0]).toMatchObject({
      id: next.id,
      canConfirmPayment: true,
      canDeliver: false,
    });

    await orders.recover(leader.id, team.id, original.id, {
      items: [{ variantId: variant.id, good: 1, damaged: 0 }],
      requestId: randomUUID(),
    });
    await orders.settle(admin.id, team.id, leader.id, {
      action: 'WRITE_OFF_DAMAGED',
      items: [{ variantId: variant.id, quantity: 1 }],
      requestId: randomUUID(),
    });
    expect(await stock()).toBe(93);
    const centralReceipt = {
      action: 'RETURN_CENTRAL' as const,
      items: [{ variantId: variant.id, quantity: 1 }],
      requestId: randomUUID(),
    };
    await orders.settle(admin.id, team.id, leader.id, centralReceipt);
    await orders.settle(admin.id, team.id, leader.id, centralReceipt);
    expect(await stock()).toBe(94);
    expect((await held(original.id)).lines[0]).toMatchObject({
      volunteer_qty: 1,
    });

    await orders.recover(leader.id, team.id, original.id, {
      items: [{ variantId: variant.id, good: 1, damaged: 0 }],
      requestId: randomUUID(),
    });
    const [first, second] = await Promise.all([
      reserveOrder('competition-a', 1),
      reserveOrder('competition-b', 1),
    ]);
    const [firstBatch, secondBatch] = await Promise.all(
      [first, second].map((order) =>
        orders.create(admin.id, {
          name: order.code,
          teamId: team.id,
          leaderId: leader.id,
          orderIds: [order.id],
        }),
      ),
    );
    expect(firstBatch.id).not.toBe(secondBatch.id);
    const [firstRow, secondRow] = await Promise.all([
      held(first.id),
      held(second.id),
    ]);
    expect(
      firstRow.lines[0].team_allocated_qty +
        secondRow.lines[0].team_allocated_qty,
    ).toBe(1);
    expect(firstRow.lines[0].central_qty + secondRow.lines[0].central_qty).toBe(
      1,
    );
    expect(await stock()).toBe(93);

    const teamStockOrder =
      firstRow.lines[0].team_allocated_qty === 1 ? first : second;
    const centralStockOrder = teamStockOrder.id === first.id ? second : first;
    expect((await held(teamStockOrder.id)).status).toBe('HANDED_OVER');
    await orders.cancelBomb(leader.id, team.id, teamStockOrder.id, {
      reason: 'Không nhận hàng',
    });
    expect(await stock()).toBe(93);
    await orders.cancelAsAdmin(admin.id, centralStockOrder.id, {
      reason: 'Không nhận hàng',
    });
    expect(await stock()).toBe(94);
    const counts = await prisma.warehouse_team_stock.findUniqueOrThrow({
      where: {
        team_id_leader_id_variant_id: {
          team_id: team.id,
          leader_id: leader.id,
          variant_id: variant.id,
        },
      },
    });
    expect(counts).toMatchObject({ good_qty: 1, damaged_qty: 0 });

    const paid = await reserveOrder('paid-refusal', 1);
    const payments = new TeamOrderPaymentService(prisma as PrismaService);
    await payments.confirm(volunteer.id, paid.code, { method: 'CASH' });
    const paidBatch = await orders.create(admin.id, {
      name: 'Paid exception',
      teamId: team.id,
      leaderId: leader.id,
      orderIds: [paid.id],
    });
    await orders.handover(leader.id, team.id, paidBatch.id, {
      orderIds: [paid.id],
      volunteerId: volunteer.id,
    });
    await expect(
      orders.cancelBomb(leader.id, team.id, paid.id, { reason: 'Không nhận' }),
    ).rejects.toThrow('chưa thanh toán');
    const firstFailure = {
      reason: 'Khách không có mặt',
      expectedDeliveryAttempts: 0,
    };
    const reportFirstFailure = () =>
      orders.reportDeliveryFailure(
        volunteer.id,
        team.id,
        paid.id,
        firstFailure,
      );
    await expect(
      Promise.all([reportFirstFailure(), reportFirstFailure()]),
    ).resolves.toEqual([{ ok: true }, { ok: true }]);
    const failedAt = (await held(paid.id)).order?.delivery_failed_at;
    await orders.reportPaidRefusal(leader.id, team.id, paid.id, 'Không nhận');
    await orders.reportPaidRefusal(leader.id, team.id, paid.id, 'Không nhận');
    expect((await held(paid.id)).order).toMatchObject({
      order_status: 'DELIVERY_FAILED',
      payment_status: 'SUCCESS',
      delivery_attempts: 1,
      delivery_failed_reason: firstFailure.reason,
      delivery_failed_at: failedAt,
    });
    expect((await held(paid.id)).lines[0].volunteer_qty).toBe(1);
    const paidDetail = await reads.batch(paidBatch.id, {
      teamId: team.id,
      leaderId: leader.id,
    });
    expect(paidDetail.orders[0]).toMatchObject({
      canReportPaidRefusal: false,
      deliveryFailedReason: firstFailure.reason,
      refusalReason: 'Không nhận',
    });
    const staleDeliveryRace = await Promise.allSettled([
      orders.retryDelivery(volunteer.id, team.id, paid.id, 1),
      orders.delivered(volunteer.id, team.id, paid.id, 0),
    ]);
    expect(staleDeliveryRace.map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect((await held(paid.id)).order).toMatchObject({
      order_status: 'PAID',
      payment_status: 'SUCCESS',
      delivery_attempts: 1,
    });
    expect((await held(paid.id)).lines[0].volunteer_qty).toBe(1);
    const retriedDetail = await reads.batch(paidBatch.id);
    expect(retriedDetail.orders[0]).toMatchObject({
      canReportPaidRefusal: true,
      deliveryFailedReason: firstFailure.reason,
      refusalReason: null,
    });
    const history = await reads.deliveryHistory(paid.id, {
      teamId: team.id,
      actorId: volunteer.id,
    });
    expect(history.data.map(({ kind }) => kind)).toEqual([
      'FAILED',
      'ESCALATED',
      'RETRY',
    ]);
    const outcomeRace = await Promise.allSettled([
      orders.reportDeliveryFailure(volunteer.id, team.id, paid.id, {
        reason: 'Khách xin dời lịch',
        expectedDeliveryAttempts: 1,
      }),
      orders.delivered(volunteer.id, team.id, paid.id, 1),
    ]);
    expect(
      outcomeRace.filter(({ status }) => status === 'fulfilled'),
    ).toHaveLength(1);
    const outcome = await held(paid.id);
    expect(outcome.order?.payment_status).toBe('SUCCESS');
    if (outcomeRace[0].status === 'fulfilled') {
      expect(outcome.order).toMatchObject({
        order_status: 'DELIVERY_FAILED',
        delivery_attempts: 2,
      });
      expect(outcome.lines[0]).toMatchObject({
        volunteer_qty: 1,
        customer_qty: 0,
      });
    } else {
      expect(outcome.order).toMatchObject({
        order_status: 'FULFILLED',
        delivery_attempts: 1,
      });
      expect(outcome.lines[0]).toMatchObject({
        volunteer_qty: 0,
        customer_qty: 1,
      });
    }
    expect(await prisma.payments.count({ where: { order_id: paid.id } })).toBe(
      1,
    );
    await payments.confirm(volunteer.id, next.code, {
      method: 'MANUAL_TRANSFER',
      transactionId: `test-${suffix}`,
    });
    expect((await held(next.id)).order).toMatchObject({
      order_status: 'FULFILLED',
      payment_status: 'SUCCESS',
    });
    expect(await stock()).toBe(94);
  }, 20000);
});

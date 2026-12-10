import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';

const warehouseDatabase = process.env.TEAM_WAREHOUSE_TEST_DATABASE_URL;
const describeWarehouse = warehouseDatabase ? describe : describe.skip;

describeWarehouse('bulk warehouse batches on migrated PostgreSQL', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: warehouseDatabase });
  });

  afterAll(async () => prisma?.$disconnect());

  it('creates and dispatches over 200 matching orders through a filtered selection', async () => {
    const suffix = randomUUID().slice(0, 8);
    const createUser = (name: string, role: 'ADMIN' | 'STAFF' = 'STAFF') =>
      prisma.users.create({
        data: {
          full_name: name,
          email: `${suffix}-${name}@example.invalid`,
          password_hash: 'integration-fixture',
          role,
        },
      });
    const [team, admin, leader, seller, other, product] = await Promise.all([
      prisma.teams.create({
        data: { name: 'Bulk test team', code: `bulk-${suffix}` },
      }),
      createUser('BulkAdmin', 'ADMIN'),
      createUser('BulkLeader'),
      createUser('BulkSeller'),
      createUser('BulkOther'),
      prisma.products.create({ data: { name: 'Bulk test product' } }),
    ]);
    await prisma.team_members.createMany({
      data: [
        { team_id: team.id, user_id: leader.id, role: 'MANAGER' },
        { team_id: team.id, user_id: seller.id, role: 'STAFF' },
        { team_id: team.id, user_id: other.id, role: 'STAFF' },
      ],
    });
    const variant = await prisma.product_variants.create({
      data: {
        product_id: product.id,
        sku: `bulk-${suffix}`,
        stock: 500,
        price_vnd: 10000,
      },
    });
    const sample = {
      team_id: team.id,
      seller_user_id: seller.id,
      order_title: product.name,
      full_name: 'Bulk customer',
      phone: '0000000000',
      grand_total_vnd: 10000,
      payment_status: 'SUCCESS',
      order_status: 'PAID',
      created_at: new Date('2026-12-05T17:00:00.000Z'),
    } as const;
    const base = (index: number) => ({
      ...sample,
      id: randomUUID(),
      code: `bulk-${suffix}-${index}`,
    });
    const matching = Array.from({ length: 201 }, (_, index) => base(index));
    const fallback = {
      ...base(201),
      seller_user_id: null,
      created_at: new Date('2026-12-06T16:59:59.999Z'),
    };
    const otherSeller = { ...base(202), seller_user_id: other.id };
    const pending = {
      ...base(203),
      payment_status: 'PENDING',
      order_status: 'CREATED',
    } as const;
    const shipping = base(204);
    const tooEarly = {
      ...base(205),
      created_at: new Date('2026-12-05T16:59:59.999Z'),
    };
    const tooLate = {
      ...base(206),
      created_at: new Date('2026-12-06T17:00:00.000Z'),
    };
    const differentName = { ...base(207), full_name: 'Unrelated customer' };
    const nameOnly = {
      ...base(208),
      seller_user_id: null,
      seller_name_snapshot: 'Historic seller',
    };
    const assignedAdmin = { ...base(209), seller_user_id: null };

    const records = [
      ...matching,
      fallback,
      otherSeller,
      pending,
      shipping,
      tooEarly,
      tooLate,
      differentName,
      nameOnly,
      assignedAdmin,
    ];
    await prisma.orders.createMany({ data: records });
    await prisma.$executeRaw`
      UPDATE orders
      SET created_at = '2026-12-06T16:59:59.999500Z'::timestamptz
      WHERE id = ${fallback.id}::uuid
    `;
    await prisma.order_items.createMany({
      data: records.map(({ id }) => ({
        order_id: id,
        variant_id: variant.id,
        title_snapshot: product.name,
      })),
    });
    await prisma.shipments.createMany({
      data: [
        {
          order_id: fallback.id,
          status: 'ASSIGNED',
          assigned_user_id: seller.id,
        },
        {
          order_id: otherSeller.id,
          status: 'ASSIGNED',
          assigned_user_id: seller.id,
        },
        {
          order_id: shipping.id,
          status: 'IN_TRANSIT',
          assigned_user_id: seller.id,
        },
        {
          order_id: nameOnly.id,
          status: 'ASSIGNED',
          assigned_user_id: seller.id,
        },
        {
          order_id: assignedAdmin.id,
          status: 'ASSIGNED',
          assigned_user_id: admin.id,
        },
      ],
    });

    const read = new TeamWarehouseReadService(prisma as PrismaService);
    const commands = new TeamWarehouseCommands(prisma as PrismaService);
    const filters = {
      q: 'bulk Customer',
      volunteerId: seller.id,
      paymentStatus: 'SUCCESS',
      from: '2026-12-05T17:00:00.000Z',
      to: '2026-12-06T16:59:59.999Z',
    } as const;
    const previewRange = {
      teamId: team.id,
      from: filters.from,
      to: filters.to,
    };
    await expect(read.preview(previewRange)).resolves.toMatchObject({
      totalOrders: 208,
      paidOrders: 207,
      pendingOrders: 1,
      items: [{ variantId: variant.id, quantity: 208, centralRequired: 208 }],
      teams: [{ teamId: team.id, totalOrders: 208 }],
    });
    const page = await read.candidates({
      teamId: team.id,
      ...filters,
      page: 11,
      limit: 20,
    });
    expect(page.total).toBe(203);
    expect(page.data).toContainEqual(
      expect.objectContaining({
        id: fallback.id,
        volunteerName: seller.full_name,
      }),
    );
    await expect(read.candidateVolunteers(team.id)).resolves.toEqual({
      volunteers: [
        { id: other.id, name: other.full_name },
        { id: seller.id, name: seller.full_name },
      ],
    });
    const [excluded, ...selected] = matching;
    const input = {
      name: 'Bulk integration test',
      teamId: team.id,
      leaderId: leader.id,
      selection: {
        mode: 'ALL',
        requestId: randomUUID(),
        filters,
        expectedCount: 202,
        excludedOrderIds: [excluded.id],
      },
    } as const;
    const selection = {
      ...input.selection,
      excludedOrderIds: [...input.selection.excludedOrderIds],
    };
    await expect(
      commands.create(admin.id, {
        ...input,
        selection: { ...selection, expectedCount: 203 },
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { error_code: 'WAREHOUSE_CANDIDATES_CHANGED' },
    });

    const [batch, retry] = await Promise.all([
      commands.create(admin.id, { ...input, selection }),
      commands.create(admin.id, { ...input, selection }),
    ]);
    expect(batch).toEqual({ id: selection.requestId });
    expect(retry).toEqual(batch);
    await expect(
      commands.create(admin.id, {
        ...input,
        selection: { ...selection, excludedOrderIds: [] },
      }),
    ).rejects.toMatchObject({ status: 409 });

    const orderIds = [...selected, fallback, shipping].map(({ id }) => id);
    const batchRows = await prisma.warehouse_batch_orders.findMany({
      where: { batch_id: batch.id },
      select: { order_id: true, lines: { select: { central_qty: true } } },
    });
    expect(batchRows.map(({ order_id }) => order_id).sort()).toEqual(
      orderIds.sort(),
    );
    expect(batchRows.every(({ lines }) => lines[0]?.central_qty === 1)).toBe(
      true,
    );
    await expect(
      commands.adminDispatch(admin.id, batch.id, {
        orderIds,
        action: 'DISPATCH',
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      prisma.warehouse_batch_orders.count({
        where: { batch_id: batch.id, status: 'HANDED_OVER' },
      }),
    ).resolves.toBe(202);
    await expect(read.preview(previewRange)).resolves.toMatchObject({
      totalOrders: 6,
      paidOrders: 5,
      pendingOrders: 1,
      items: [{ variantId: variant.id, quantity: 6, centralRequired: 6 }],
    });
    await expect(
      read.candidates({ teamId: team.id, ...filters, page: 1, limit: 20 }),
    ).resolves.toMatchObject({
      total: 1,
      data: [{ id: excluded.id }],
    });
  }, 20000);
});

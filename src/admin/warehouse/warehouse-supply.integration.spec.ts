import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';
import { WarehouseSupplyService } from './warehouse-supply.service';

const database = process.env.TEAM_WAREHOUSE_TEST_DATABASE_URL;
const describeSupply = database ? describe : describe.skip;

describeSupply('warehouse supply on PostgreSQL', () => {
  let prisma: PrismaClient;
  let supply: WarehouseSupplyService;

  beforeAll(() => {
    prisma = new PrismaClient({ datasourceUrl: database });
    supply = new WarehouseSupplyService(prisma as PrismaService);
  });

  afterAll(() => prisma?.$disconnect());

  it('moves a partial receipt through handover, delivery across batches and safe return', async () => {
    const suffix = randomUUID();
    const newAccount = (name: string, role: 'ADMIN' | 'STAFF' = 'STAFF') =>
      prisma.users.create({
        data: {
          full_name: name,
          email: `${name}-${suffix}@example.invalid`,
          password_hash: 'fixture',
          role,
        },
      });
    const [team, admin, leader, volunteer, otherLeader, product] =
      await Promise.all([
        prisma.teams.create({ data: { name: 'Supply', code: `s-${suffix}` } }),
        newAccount('Admin', 'ADMIN'),
        newAccount('Leader'),
        newAccount('Volunteer'),
        newAccount('Other leader'),
        prisma.products.create({ data: { name: 'Supply test' } }),
      ]);
    await prisma.team_members.createMany({
      data: [
        { team_id: team.id, user_id: leader.id, role: 'MANAGER' },
        { team_id: team.id, user_id: volunteer.id, role: 'STAFF' },
        { team_id: team.id, user_id: otherLeader.id, role: 'MANAGER' },
      ],
    });
    const variant = await prisma.product_variants.create({
      data: {
        product_id: product.id,
        sku: suffix,
        stock: 17,
        price_vnd: 10000,
      },
    });
    const originalOrder = await prisma.orders.create({
      data: {
        code: suffix,
        team_id: team.id,
        seller_user_id: volunteer.id,
        order_title: 'Supply test',
        full_name: 'Buyer',
        phone: '0000000000',
        fulfillment_type: 'DELIVERY',
        grand_total_vnd: 50000,
        items: {
          create: {
            variant_id: variant.id,
            quantity: 5,
            title_snapshot: 'Supply test',
          },
        },
        shipment: {
          create: { assigned_user_id: volunteer.id, status: 'ASSIGNED' },
        },
      },
    });
    const options = {
      teamId: team.id,
      leaderId: leader.id,
      cutoff: new Date().toISOString(),
    };
    const preview = await supply.preview(options);
    expect(preview.lines).toMatchObject([
      { variantId: variant.id, required: 5 },
    ]);
    const create = {
      ...options,
      name: 'Afternoon',
      requestId: randomUUID(),
      expectedVersion: preview.version,
    };
    const first = await supply.create(admin.id, create);
    const commands = new TeamWarehouseCommands(prisma as PrismaService);
    await expect(commands.create(admin.id, {
      teamId: team.id, leaderId: leader.id, name: 'Duplicate old batch',
      orderIds: [originalOrder.id],
    })).rejects.toThrow('đã tính trong phiếu lấy hàng');
    await expect(supply.create(admin.id, create)).resolves.toEqual(first);
    await expect(
      supply.create(admin.id, { ...create, requestId: randomUUID() }),
    ).rejects.toMatchObject({ status: 409 });
    const received = {
      items: [{ variantId: variant.id, quantity: 3 }],
      requestId: randomUUID(),
    };
    await expect(
      supply.accept(leader.id, team.id, first.id, received),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      supply.receive(admin.id, first.id, {
        ...received,
        items: [{ variantId: variant.id, quantity: 6 }],
      }),
    ).rejects.toMatchObject({ status: 409 });
    await Promise.all([
      supply.receive(admin.id, first.id, received),
      supply.receive(admin.id, first.id, received),
    ]);
    await expect(
      supply.accept(otherLeader.id, team.id, first.id, received),
    ).rejects.toMatchObject({ status: 404 });
    const accepted = {
      items: [{ variantId: variant.id, quantity: 2 }],
      requestId: randomUUID(),
    };
    await supply.accept(leader.id, team.id, first.id, accepted);
    await supply.accept(leader.id, team.id, first.id, accepted);
    const handover = {
      ...accepted,
      volunteerId: volunteer.id,
      requestId: randomUUID(),
    };
    await expect(
      supply.handover(volunteer.id, team.id, handover),
    ).rejects.toMatchObject({ status: 403 });
    await supply.handover(leader.id, team.id, handover);
    await supply.handover(leader.id, team.id, handover);
    await expect(
      supply.handover(leader.id, team.id, {
        ...handover,
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 409 });

    await expect(supply.plans(options)).resolves.toMatchObject({
      data: [
        { id: first.id, lines: [{ ordered: 5, received: 3, accepted: 2 }] },
      ],
    });
    await expect(
      prisma.warehouse_volunteer_pool.findFirst({
        where: { team_id: team.id },
      }),
    ).resolves.toMatchObject({
      volunteer_id: volunteer.id,
      variant_id: variant.id,
      quantity: 2,
    });
    await expect(supply.stock(leader.id, team.id)).resolves.toEqual({
      data: [],
    });
    const newOrder = await prisma.orders.create({
      data: {
        code: `X-${suffix}`,
        team_id: team.id,
        seller_user_id: volunteer.id,
        order_title: 'Outside cutoff',
        full_name: 'Another buyer',
        phone: '0000000000',
        created_at: new Date(Date.parse(options.cutoff) + 1000),
        fulfillment_type: 'DELIVERY',
        grand_total_vnd: 10000,
        items: {
          create: {
            variant_id: variant.id,
            quantity: 1,
            title_snapshot: 'Supply test',
          },
        },
        shipment: {
          create: { assigned_user_id: volunteer.id, status: 'ASSIGNED' },
        },
      },
    });
    await commands.delivered(volunteer.id, team.id, newOrder.id, 0, true);
    await commands.delivered(volunteer.id, team.id, newOrder.id, 0, true);
    await expect(
      readVolunteerHoldings(prisma, team.id, volunteer.id),
    ).resolves.toMatchObject({
      heldQuantity: 1,
      deficitQuantity: 0,
    });
    await expect(supply.preview(options)).resolves.toMatchObject({
      orderCount: 1,
      lines: [{ demand: 5, volunteerHeld: 1, incoming: 3, required: 1 }],
    });
    const close = { items: [], requestId: randomUUID(), close: true };
    await supply.receive(admin.id, first.id, close);
    await supply.receive(admin.id, first.id, close);
    await expect(supply.preview(options)).resolves.toMatchObject({
      orderCount: 1,
      lines: [{ demand: 5, volunteerHeld: 1, incoming: 1, required: 3 }],
    });
    await expect(
      supply.volunteerStock(leader.id, team.id, volunteer.id),
    ).resolves.toMatchObject({
      data: [{ variantId: variant.id, available: 1 }],
    });
    await expect(
      supply.returnStock(leader.id, team.id, {
        ...handover,
        requestId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    const returned = {
      ...handover,
      requestId: randomUUID(),
      items: [{ variantId: variant.id, quantity: 1 }],
    };
    await supply.returnStock(leader.id, team.id, returned);
    await supply.returnStock(leader.id, team.id, returned);
    await expect(supply.preview(options)).resolves.toMatchObject({
      lines: [
        {
          demand: 5,
          volunteerHeld: 0,
          teamAvailable: 1,
          incoming: 1,
          required: 3,
        },
      ],
    });
    await expect(
      prisma.product_variants.findUnique({ where: { id: variant.id } }),
    ).resolves.toMatchObject({ stock: 17 });
  });
});

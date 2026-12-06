import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseReadService } from './team-warehouse-read.service';
import { OrderPreparationController } from './order-preparation.controller';
import { OrderPreparationService } from './order-preparation.service';
import { OrderPreparationSelectionDto } from './order-preparation.dto';

const subject = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const orderId = '5d8f1b81-3ce1-453c-b1c5-bf831933ec93';
const testSecret = 'order-preparation-synthetic-test-secret';
const base = '/api/team/warehouse/preparation';

describe('order preparation HTTP boundaries', () => {
  let app: INestApplication;
  let originalSecret: string | undefined;
  const prisma = {
    users: { findUnique: jest.fn() },
    team_members: { findFirst: jest.fn() },
    orders: { count: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    product_variants: { findMany: jest.fn() },
  };
  const authorization = `Bearer ${new JwtService({ secret: testSecret }).sign({ sub: subject, role: 'STAFF' })}`;

  beforeAll(async () => {
    originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = testSecret;
    const module = await Test.createTestingModule({
      controllers: [OrderPreparationController],
      providers: [
        OrderPreparationService,
        TeamWarehouseReadService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });
  beforeEach(() => {
    jest.resetAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'STAFF' });
    prisma.team_members.findFirst.mockResolvedValue({ id: 'membership' });
    prisma.orders.count.mockResolvedValue(0);
    prisma.orders.findMany.mockResolvedValue([]);
    prisma.product_variants.findMany.mockResolvedValue([]);
  });

  it('blocks anonymous callers before accessing orders', async () => {
    await request(app.getHttpServer())
      .get(`${base}/orders?teamId=${teamId}`)
      .expect(401);
    await request(app.getHttpServer())
      .post(`${base}/summary`)
      .send({ teamId })
      .expect(401);
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it('requires the active STAFF manager of the requested team for both endpoints', async () => {
    prisma.team_members.findFirst.mockResolvedValue(null);
    await request(app.getHttpServer())
      .get(`${base}/orders?teamId=${teamId}`)
      .set('Authorization', authorization)
      .expect(403);
    await request(app.getHttpServer())
      .post(`${base}/summary`)
      .set('Authorization', authorization)
      .send({ teamId, filters: {}, selection: { mode: 'ALL' } })
      .expect(403);
    expect(prisma.team_members.findFirst).toHaveBeenCalledWith({
      where: {
        team_id: teamId,
        team: { is_active: true },
        user: { role: 'STAFF' },
        user_id: subject,
        role: 'MANAGER',
      },
      select: { id: true },
    });
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it('returns paged orders and readonly selection totals for a lead', async () => {
    const list = await request(app.getHttpServer())
      .get(`${base}/orders?teamId=${teamId}`)
      .set('Authorization', authorization)
      .expect(200);
    expect(list.body).toEqual({ data: [], total: 0, page: 1, limit: 15 });
    const summary = await request(app.getHttpServer())
      .post(`${base}/summary`)
      .set('Authorization', authorization)
      .send({
        teamId,
        filters: {},
        selection: { mode: 'EXPLICIT', orderIds: [] },
      })
      .expect(200);
    expect(summary.body).toMatchObject({
      orderCount: 0,
      totalQuantity: 0,
      items: [],
    });
    expect(prisma.orders.update).not.toHaveBeenCalled();
  });

  it.each([
    'teamId=bad',
    `teamId=${teamId}&limit=101`,
    `teamId=${teamId}&page=0`,
    `teamId=${teamId}&orderStatus=CANCELLED`,
    `teamId=${teamId}&paymentStatus=REFUNDED`,
    `teamId=${teamId}&paymentMethod=OTHER`,
    `teamId=${teamId}&from=not-a-date`,
    `teamId=${teamId}&variantId=bad`,
    `teamId=${teamId}&q=${'a'.repeat(121)}`,
  ])('rejects invalid filter %s', async (query) => {
    await request(app.getHttpServer())
      .get(`${base}/orders?${query}`)
      .set('Authorization', authorization)
      .expect(400);
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'WRONG' },
    { mode: 'EXPLICIT', orderIds: ['bad'] },
    { mode: 'EXPLICIT', orderIds: [orderId, orderId] },
    { mode: 'ALL', excludedOrderIds: ['bad'] },
  ])('rejects invalid selection before reading orders', async (selection) => {
    await request(app.getHttpServer())
      .post(`${base}/summary`)
      .set('Authorization', authorization)
      .send({ teamId, filters: {}, selection })
      .expect(400);
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it('rejects oversized selection arrays without truncating the caller’s selection', async () => {
    const selection = plainToInstance(OrderPreparationSelectionDto, {
      mode: 'EXPLICIT',
      orderIds: Array.from(
        { length: 5001 },
        (_, index) =>
          `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      ),
    });
    const errors = await validate(selection);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'orderIds',
          constraints: expect.objectContaining({
            arrayMaxSize: expect.any(String),
          }),
        }),
      ]),
    );
    expect(selection.orderIds).toHaveLength(5001);
  });

  it.each([
    { mode: 'EXPLICIT', orderIds: null },
    { mode: 'ALL', excludedOrderIds: null },
  ])(
    'rejects explicit null selection arrays before reading orders',
    async (selection) => {
      await request(app.getHttpServer())
        .post(`${base}/summary`)
        .set('Authorization', authorization)
        .send({ teamId, filters: {}, selection })
        .expect(400);
      expect(prisma.orders.findMany).not.toHaveBeenCalled();
    },
  );

  it('validates nested summary filters and reversed dates', async () => {
    for (const filters of [
      { variantId: 'bad' },
      { from: '2026-12-07T00:00:00Z', to: '2026-12-06T00:00:00Z' },
    ]) {
      await request(app.getHttpServer())
        .post(`${base}/summary`)
        .set('Authorization', authorization)
        .send({ teamId, filters, selection: { mode: 'ALL' } })
        .expect(400);
    }
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });

  it.each([
    { filters: [], selection: { mode: 'ALL' } },
    { filters: {}, selection: [] },
    { filters: null, selection: { mode: 'ALL' } },
    { filters: {}, selection: null },
  ])('requires object-shaped nested summary input', async (nested) => {
    await request(app.getHttpServer())
      .post(`${base}/summary`)
      .set('Authorization', authorization)
      .send({ teamId, ...nested })
      .expect(400);
    expect(prisma.orders.findMany).not.toHaveBeenCalled();
  });
});

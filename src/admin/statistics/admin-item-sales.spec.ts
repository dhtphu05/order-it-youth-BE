import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';
import type { Server } from 'node:http';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminStatisticsController } from './admin-statistics.controller';
import { AdminStatisticsService } from './admin-statistics.service';

const route = '/api/admin/statistics/items';
const userId = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const jwtSecret = 'item-sales-synthetic-test-secret';
const authorization = `Bearer ${new JwtService({ secret: jwtSecret }).sign({ sub: userId })}`;

const queryRaw = jest.fn<Promise<unknown[]>, [Prisma.Sql]>();
const findUser = jest.fn();
const findTeams = jest.fn();

describe('Admin item sales HTTP', () => {
  let app: INestApplication;
  let server: Server;
  let originalSecret: string | undefined;

  beforeAll(async () => {
    originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = jwtSecret;
    const module = await Test.createTestingModule({
      controllers: [AdminStatisticsController],
      providers: [
        AdminStatisticsService,
        {
          provide: PrismaService,
          useValue: {
            users: { findUnique: findUser },
            teams: { findMany: findTeams },
            $queryRaw: queryRaw,
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app?.close();
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });

  beforeEach(() => {
    jest.resetAllMocks();
    findUser.mockResolvedValue({ id: userId, role: 'ADMIN' });
    queryRaw.mockResolvedValue([]);
    findTeams.mockResolvedValue([
      { id: teamId, name: 'Đội từng bán', is_active: false },
    ]);
  });

  it('requires a signed-in admin before reading item counts', async () => {
    await request(server).get(route).expect(401);
    findUser.mockResolvedValue({ id: userId, role: 'STAFF' });
    await request(server)
      .get(route)
      .set('Authorization', authorization)
      .expect(403);
    await request(server)
      .get(route)
      .query({ teamId: 'invalid' })
      .set('Authorization', authorization)
      .expect(403);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('returns paid and pending quantities for each distinct item', async () => {
    const items = [
      {
        id: 'variant:1',
        kind: 'variant',
        name: 'Trà đào',
        sku: 'TEA',
        paidQuantity: 9n,
        pendingQuantity: 3n,
      },
      {
        id: 'combo:1',
        kind: 'combo',
        name: 'Trà đào',
        sku: null,
        paidQuantity: 5n,
        pendingQuantity: 0n,
      },
      {
        id: 'legacy:Ly cũ',
        kind: 'legacy',
        name: 'Ly cũ',
        sku: null,
        paidQuantity: 0n,
        pendingQuantity: 2n,
      },
    ];
    queryRaw.mockResolvedValueOnce(items);

    await request(server)
      .get(route)
      .set('Authorization', authorization)
      .expect(200, {
        teams: [{ id: teamId, name: 'Đội từng bán', isActive: false }],
        items: items.map(({ paidQuantity, pendingQuantity, ...item }) => ({
          ...item,
          paidQuantity: Number(paidQuantity),
          pendingQuantity: Number(pendingQuantity),
          totalQuantity: Number(paidQuantity + pendingQuantity),
        })),
      });
    expect(queryRaw.mock.lastCall?.[0].values).toEqual([]);
    expect(findTeams).toHaveBeenCalledWith({
      select: { id: true, name: true, is_active: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  });

  it('uses the selected team and half-open Vietnam calendar-day bounds', async () => {
    await request(server)
      .get(route)
      .query({ teamId, from: '2026-12-01', to: '2026-12-05' })
      .set('Authorization', authorization)
      .expect(200, {
        items: [],
        teams: [{ id: teamId, name: 'Đội từng bán', isActive: false }],
      });
    expect(queryRaw.mock.lastCall?.[0].values).toEqual([
      teamId,
      new Date('2026-11-30T17:00:00.000Z'),
      new Date('2026-12-05T17:00:00.000Z'),
    ]);
  });

  it('uses the exact creation window across time zones and includes the final millisecond', async () => {
    await request(server)
      .get(route)
      .query({
        teamId,
        from: '2026-12-07T08:30:00+07:00',
        to: '2026-12-07T04:00:59.999Z',
      })
      .set('Authorization', authorization)
      .expect(200);

    expect(queryRaw.mock.lastCall?.[0].values).toEqual([
      teamId,
      new Date('2026-12-07T01:30:00.000Z'),
      new Date('2026-12-07T04:01:00.000Z'),
    ]);
    expect(queryRaw.mock.lastCall?.[0].sql).toContain(
      'o.created_at >= ?::timestamptz',
    );
    expect(queryRaw.mock.lastCall?.[0].sql).toContain(
      'o.created_at < ?::timestamptz',
    );
  });

  it.each([
    ['from', '>=', '2026-12-07T01:30:00.000Z'],
    ['to', '<', '2026-12-07T01:30:00.001Z'],
  ])('supports a one-sided timestamp in %s', async (bound, operator, value) => {
    await request(server)
      .get(route)
      .query({ [bound]: '2026-12-07T01:30:00.000Z' })
      .set('Authorization', authorization)
      .expect(200);

    expect(queryRaw.mock.lastCall?.[0].values).toEqual([new Date(value)]);
    expect(queryRaw.mock.lastCall?.[0].sql).toContain(
      `o.created_at ${operator} ?::timestamptz`,
    );
  });

  it.each([
    { teamId: 'invalid' },
    { from: '2026-12-01' },
    { to: '2026-12-01' },
    { from: '2026-12-06', to: '2026-12-05' },
    { from: '2026-02-29', to: '2026-03-01' },
    { from: '2026-12-01T00:00:00Z', to: '2026-12-05' },
    { from: '2026-12-01', to: '2026-12-05T00:00:00Z' },
    { from: '2026-12-07T08:30:00' },
    { to: '2026-12-07T04:00:59.999999Z' },
    { to: '2026-02-29T08:30:00+07:00' },
    {
      from: '2026-12-07T09:00:00+06:00',
      to: '2026-12-07T10:00:00+08:00',
    },
  ])('rejects invalid filters %j before querying item rows', async (query) => {
    await request(server)
      .get(route)
      .query(query)
      .set('Authorization', authorization)
      .expect(400);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});

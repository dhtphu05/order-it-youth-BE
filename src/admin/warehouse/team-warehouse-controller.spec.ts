import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { TeamWarehouseCommands } from './team-warehouse-commands.service';
import {
  AdminTeamWarehouseController,
  TeamWarehouseController,
} from './team-warehouse-controller';
import { TeamWarehouseReadService } from './team-warehouse-read.service';

const subject = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const batchId = 'd25a3232-808c-4f5c-8843-451132b06c58';
const orderId = '5d8f1b81-3ce1-453c-b1c5-bf831933ec93';
const testSecret = 'team-warehouse-synthetic-test-secret';

const prisma = {
  $transaction: jest.fn(),
  users: { findUnique: jest.fn() },
  team_members: { findFirst: jest.fn() },
  warehouse_batches: { findFirst: jest.fn() },
  orders: { count: jest.fn(), findMany: jest.fn() },
};
const commands = {
  adminDispatch: jest.fn(),
  create: jest.fn(),
  delivered: jest.fn(),
  reportDeliveryFailure: jest.fn(),
  retryDelivery: jest.fn(),
};

describe('team warehouse HTTP boundaries', () => {
  let app: INestApplication<Server>;
  let originalSecret: string | undefined;
  const authorization = `Bearer ${new JwtService({ secret: testSecret }).sign({ sub: subject, role: 'ADMIN' })}`;

  beforeAll(async () => {
    originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = testSecret;
    const module = await Test.createTestingModule({
      controllers: [AdminTeamWarehouseController, TeamWarehouseController],
      providers: [
        TeamWarehouseReadService,
        { provide: PrismaService, useValue: prisma },
        { provide: TeamWarehouseCommands, useValue: commands },
      ],
    }).compile();
    app = module.createNestApplication<INestApplication<Server>>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
  });

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'STAFF' });
  });

  it('validates the explicit delivery-before-handover request before forwarding it', async () => {
    const post = (body: object) => request(app.getHttpServer())
      .post(`/api/team/warehouse/orders/${orderId}/delivered`)
      .set('Authorization', authorization)
      .query({ teamId })
      .send(body);
    commands.delivered.mockResolvedValue({ ok: true });
    await post({ allowUnrecordedHandover: 'true', expectedDeliveryAttempts: 0 }).expect(400);
    await post({ allowUnrecordedHandover: true }).expect(400);
    expect(commands.delivered).not.toHaveBeenCalled();
    await post({ allowUnrecordedHandover: true, expectedDeliveryAttempts: 0 }).expect(200, { ok: true });
    expect(commands.delivered).toHaveBeenCalledWith(subject, teamId, orderId, 0, true);
  });

  it('requires active membership and manager access to read another volunteer’s holdings', async () => {
    prisma.$transaction.mockImplementation((read) => read(prisma));
    const route = '/api/team/warehouse/volunteer-holdings';
    await request(app.getHttpServer()).get(route).query({ teamId }).expect(401);
    await request(app.getHttpServer()).get(route).set('Authorization', authorization).query({ teamId, volunteerId: 'incorrect' }).expect(400);
    const get = (volunteerId?: string) => request(app.getHttpServer()).get(route).set('Authorization', authorization)
      .query({ teamId, ...(volunteerId && { volunteerId }) });
    prisma.team_members.findFirst.mockResolvedValueOnce(null);
    await get().expect(403);
    expect(prisma.team_members.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ user_id: subject, team_id: teamId, role: expect.anything() }),
    }));
    prisma.team_members.findFirst.mockResolvedValueOnce({ id: 'manager' }).mockResolvedValueOnce(null);
    await get(orderId).expect(403);
    expect(prisma.team_members.findFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ user_id: subject, team_id: teamId, role: 'MANAGER' }),
    }));
    expect(prisma.team_members.findFirst).toHaveBeenNthCalledWith(3, expect.objectContaining({
      where: expect.objectContaining({ user_id: orderId, team_id: teamId }),
    }));
  });

  it('blocks anonymous requests and stale admin claims before dispatch', async () => {
    const route = `/api/admin/warehouse/team-flow/batches/${batchId}/dispatch`;
    const body = { action: 'DISPATCH', orderIds: [orderId] };
    await request(app.getHttpServer()).post(route).send(body).expect(401);
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', authorization)
      .send(body)
      .expect(403);
    expect(commands.adminDispatch).not.toHaveBeenCalled();
  });

  it('validates bulk IDs before forwarding a dispatch to the command service', async () => {
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
    commands.adminDispatch.mockResolvedValue({ ok: true });
    const route = `/api/admin/warehouse/team-flow/batches/${batchId}/dispatch`;
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', authorization)
      .send({ action: 'DISPATCH', orderIds: [orderId, orderId] })
      .expect(400);
    expect(commands.adminDispatch).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', authorization)
      .send({ action: 'DISPATCH', orderIds: [orderId] })
      .expect(200, { ok: true });
    expect(commands.adminDispatch).toHaveBeenCalledWith(subject, batchId, {
      action: 'DISPATCH',
      orderIds: [orderId],
    });
  });

  it('validates candidate filters and returns volunteer options for the selected team', async () => {
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
    prisma.orders.count.mockResolvedValue(0);
    prisma.orders.findMany.mockResolvedValue([]);
    const route = '/api/admin/warehouse/team-flow/candidates';
    const get = (url: string, query: object = {}) =>
      request(app.getHttpServer())
        .get(url)
        .set('Authorization', authorization)
        .query({ teamId, ...query });

    await get(route, { paymentStatus: 'REFUNDED' }).expect(400);
    await get(route, { volunteerId: 'wrong-id' }).expect(400);
    await get(route, { from: '2026-02-30T00:00:00Z' }).expect(400);
    await get(route, { from: '2026-W48-1' }).expect(400);
    await get(route, {
      from: '2026-12-08T00:00:00Z',
      to: '2026-12-07T00:00:00Z',
    }).expect(400);
    expect(prisma.orders.count).not.toHaveBeenCalled();
    await get(route, {
      paymentStatus: 'SUCCESS',
      volunteerId: orderId,
      from: '2026-12-07T00:00:00Z',
    }).expect(200, { data: [], total: 0 });
    await get(`${route}/volunteers`, { teamId: 'wrong-id' }).expect(400);
    await get(`${route}/volunteers`).expect(200, { volunteers: [] });
  });

  it('accepts both bulk selection modes and rejects ambiguous or invalid payloads', async () => {
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
    commands.create.mockResolvedValue({ id: batchId });
    const post = (body: object) =>
      request(app.getHttpServer())
        .post('/api/admin/warehouse/team-flow/batches')
        .set('Authorization', authorization)
        .send({ name: 'Đợt lớn', teamId, leaderId: subject, ...body });
    const selection = {
      mode: 'ALL',
      filters: { q: 'Đợt', paymentStatus: 'SUCCESS', volunteerId: subject },
      excludedOrderIds: [orderId],
      expectedCount: 201,
      requestId: batchId,
    };

    await post({}).expect(400);
    await post({ orderIds: null, selection }).expect(400);
    await post({ orderIds: [orderId], selection }).expect(400);
    await post({ selection: { ...selection, filters: null } }).expect(400);
    await post({
      selection: { ...selection, filters: { paymentStatus: 'FAILED' } },
    }).expect(400);
    await post({ selection: { ...selection, expectedCount: 0 } }).expect(400);
    expect(commands.create).not.toHaveBeenCalled();

    await post({ selection }).expect(201, { id: batchId });
    expect(commands.create).toHaveBeenCalledWith(subject, {
      name: 'Đợt lớn',
      teamId,
      leaderId: subject,
      selection,
    });

    const orderIds = Array.from({ length: 201 }, () => randomUUID());
    await post({ orderIds }).expect(201, { id: batchId });
    const route = `/api/admin/warehouse/team-flow/batches/${batchId}/dispatch`;
    commands.adminDispatch.mockResolvedValue({ ok: true });
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', authorization)
      .send({ orderIds, action: 'DISPATCH' })
      .expect(200, { ok: true });
  });

  it('blocks anonymous users and stale admin claims from warehouse previews', async () => {
    const route = '/api/admin/warehouse/team-flow/preview';
    await request(app.getHttpServer()).post(route).send({}).expect(401);
    await request(app.getHttpServer())
      .post(route)
      .set('Authorization', authorization)
      .send({})
      .expect(403);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('validates the preview scope and timestamps and opens a consistent read for admins', async () => {
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
    const route = '/api/admin/warehouse/team-flow/preview';
    const post = (body: object) =>
      request(app.getHttpServer())
        .post(route)
        .set('Authorization', authorization)
        .send(body);
    await post({ teamId: 'wrong-id' }).expect(400);
    await post({ leaders: [{ teamId, leaderId: 'wrong-id' }] }).expect(400);
    await post({ leaders: [[{ teamId, leaderId: subject }]] }).expect(400);
    await post({ leaders: [null] }).expect(400);
    await post({ leaders: null }).expect(400);
    await post({ from: 'not-a-date' }).expect(400);
    await post({ to: '2026-02-31T10:30:00+07:00' }).expect(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const result = {
      computedAt: '2026-12-06T02:00:00.000Z',
      totalOrders: 0,
      paidOrders: 0,
      pendingOrders: 0,
      items: [],
      teams: [],
    };
    prisma.$transaction.mockResolvedValue(result);
    await post({
      teamId,
      leaders: [{ teamId, leaderId: subject }],
      from: '2026-12-07T01:30:00.000Z',
      to: '2026-12-07T04:30:59.999Z',
    }).expect(200, result);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
    });
  });

  it('requires the active team manager before looking up a batch', async () => {
    prisma.team_members.findFirst.mockResolvedValue(null);
    const route = `/api/team/warehouse/batches/${batchId}?teamId=${teamId}`;
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', authorization)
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
    expect(prisma.warehouse_batches.findFirst).not.toHaveBeenCalled();
  });

  it('limits a manager batch read to their own team and custody', async () => {
    prisma.team_members.findFirst.mockResolvedValue({ id: 'membership' });
    prisma.warehouse_batches.findFirst.mockResolvedValue(null);
    const route = `/api/team/warehouse/batches/${batchId}?teamId=${teamId}&leaderId=${batchId}`;
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', authorization)
      .expect(404);
    expect(prisma.warehouse_batches.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: batchId,
          workflow_version: 2,
          team_id: teamId,
          leader_id: subject,
        },
      }),
    );
  });

  it('authenticates warehouse delivery reports and validates their reason and attempt', async () => {
    commands.reportDeliveryFailure.mockResolvedValue({ ok: true });
    const route = `/api/team/warehouse/orders/${orderId}/delivery-failed?teamId=${teamId}`;
    const post = (body: object) =>
      request(app.getHttpServer())
        .post(route)
        .set('Authorization', authorization)
        .send(body);
    await request(app.getHttpServer()).post(route).send({}).expect(401);
    await post({
      reason: 'Khách hẹn lại',
      expectedDeliveryAttempts: -1,
    }).expect(400);
    await post({ reason: 'Khách hẹn lại' }).expect(400);
    await post({ reason: '   ', expectedDeliveryAttempts: 0 }).expect(400);
    await post({ reason: 'x'.repeat(501), expectedDeliveryAttempts: 0 }).expect(
      400,
    );
    expect(commands.reportDeliveryFailure).not.toHaveBeenCalled();
    await post({
      reason: '  Khách hẹn lại  ',
      expectedDeliveryAttempts: 0,
    }).expect(200, { ok: true });
    expect(commands.reportDeliveryFailure).toHaveBeenCalledWith(
      subject,
      teamId,
      orderId,
      {
        reason: 'Khách hẹn lại',
        expectedDeliveryAttempts: 0,
      },
    );
  });

  it('authenticates warehouse retry and rejects non-numeric or invalid attempts', async () => {
    commands.retryDelivery.mockResolvedValue({ ok: true });
    const route = `/api/team/warehouse/orders/${orderId}/retry-delivery?teamId=${teamId}`;
    const post = (body: object) =>
      request(app.getHttpServer())
        .post(route)
        .set('Authorization', authorization)
        .send(body);
    await request(app.getHttpServer())
      .post(route)
      .send({ expectedDeliveryAttempts: 1 })
      .expect(401);
    await post({ expectedDeliveryAttempts: '1' }).expect(400);
    await post({ expectedDeliveryAttempts: 0.25 }).expect(400);
    expect(commands.retryDelivery).not.toHaveBeenCalled();
    await post({ expectedDeliveryAttempts: 1 }).expect(200, { ok: true });
    expect(commands.retryDelivery).toHaveBeenCalledWith(
      subject,
      teamId,
      orderId,
      1,
    );
  });
});

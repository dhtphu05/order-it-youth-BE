import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AdminWarehouseSupplyController,
  TeamWarehouseSupplyController,
} from './warehouse-supply.controller';
import { WarehouseSupplyService } from './warehouse-supply.service';

const subject = randomUUID();
const teamId = randomUUID();
const leaderId = randomUUID();
const planId = randomUUID();
const variantId = randomUUID();
const secret = randomBytes(32).toString('hex');
const prisma = { users: { findUnique: jest.fn() } };
const supply = {
  preview: jest.fn(),
  receive: jest.fn(),
  handover: jest.fn(),
  returnStock: jest.fn(),
};
const token = new JwtService({ secret }).sign({ sub: subject, role: 'ADMIN' });

describe('warehouse supply HTTP boundaries', () => {
  let app: INestApplication<Server>;
  let previousSecret: string | undefined;

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    const test = await Test.createTestingModule({
      controllers: [
        AdminWarehouseSupplyController,
        TeamWarehouseSupplyController,
      ],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: WarehouseSupplyService, useValue: supply },
      ],
    }).compile();
    app = test.createNestApplication<INestApplication<Server>>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: subject, role: 'ADMIN' });
    supply.preview.mockResolvedValue({ lines: [] });
    supply.receive.mockResolvedValue({ ok: true });
    supply.handover.mockResolvedValue({ ok: true });
    supply.returnStock.mockResolvedValue({ ok: true });
  });

  it('requires current admin role and a cutoff with timezone', async () => {
    const get = () =>
      request(app.getHttpServer()).get('/api/admin/warehouse/supply/preview');
    const input = { teamId, leaderId, cutoff: '2026-12-09T14:00:00+07:00' };
    await get().query(input).expect(401);
    prisma.users.findUnique.mockResolvedValueOnce({
      id: subject,
      role: 'STAFF',
    });
    await get().auth(token, { type: 'bearer' }).query(input).expect(403);
    await get()
      .auth(token, { type: 'bearer' })
      .query({ ...input, cutoff: '2026-12-09T14:00:00' })
      .expect(400);
    expect(supply.preview).not.toHaveBeenCalled();
    await get()
      .auth(token, { type: 'bearer' })
      .query(input)
      .expect(200, { lines: [] });
    expect(supply.preview).toHaveBeenCalledWith(input);
  });

  it('validates duplicate lines and disallows string booleans at receipt', async () => {
    const post = (body: object) =>
      request(app.getHttpServer())
        .post(`/api/admin/warehouse/supply/plans/${planId}/receive`)
        .auth(token, { type: 'bearer' })
        .send(body);
    const line = { variantId, quantity: 3 };
    const input = { items: [line], requestId: randomUUID() };
    await post({ ...input, items: [line, line] }).expect(400);
    await post({ ...input, items: [null] }).expect(400);
    await post({ ...input, close: 'true' }).expect(400);
    expect(supply.receive).not.toHaveBeenCalled();
    await post(input).expect(200, { ok: true });
    expect(supply.receive).toHaveBeenCalledWith(subject, planId, input);
  });

  it('requires bearer auth, a team scope, and positive integer quantities for team movement', async () => {
    const post = (action: string) =>
      request(app.getHttpServer()).post(`/api/team/warehouse/supply/${action}`);
    const input = {
      volunteerId: randomUUID(),
      items: [{ variantId, quantity: 1 }],
      requestId: randomUUID(),
    };
    await post('handover').query({ teamId }).send(input).expect(401);
    await post('handover')
      .auth(token, { type: 'bearer' })
      .send(input)
      .expect(400);
    await post('return')
      .auth(token, { type: 'bearer' })
      .query({ teamId })
      .send({ ...input, items: [{ variantId, quantity: -1 }] })
      .expect(400);
    expect(supply.handover).not.toHaveBeenCalled();
    expect(supply.returnStock).not.toHaveBeenCalled();
    await post('return')
      .auth(token, { type: 'bearer' })
      .query({ teamId })
      .send(input)
      .expect(200, { ok: true });
    expect(supply.returnStock).toHaveBeenCalledWith(subject, teamId, input);
  });
});

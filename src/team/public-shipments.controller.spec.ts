import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { PublicShipmentsController } from './public-shipments.controller';
import { TeamShipmentsService } from './team-shipments.service';
import { PrismaService } from '../prisma/prisma.service';

const staffId = '11111111-1111-4111-8111-111111111111';
const targetId = '22222222-2222-4222-8222-222222222222';
const TEST_JWT_SECRET = 'test-only-legacy-assignment-secret';
const actor = { id: staffId, role: 'STAFF', email: 'staff@example.test', full_name: 'Nhân viên', phone: null };
const payload = { order_code: 'IT-1', shipper_id: targetId };
function token() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ sub: staffId, role: 'SHIPPER', exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
  return `Bearer ${header}.${body}.${createHmac('sha256', TEST_JWT_SECRET).update(`${header}.${body}`).digest('base64url')}`;
}

describe('legacy assignment HTTP authentication boundary', () => {
  let app: INestApplication;
  let previousSecret: string | undefined;
  const service = { publicAssignShipper: jest.fn() };
  const prisma = { users: { findUnique: jest.fn() }, team_members: { findMany: jest.fn() } };

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const module = await Test.createTestingModule({
      controllers: [PublicShipmentsController],
      providers: [{ provide: TeamShipmentsService, useValue: service }, { provide: PrismaService, useValue: prisma }],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue(actor);
    prisma.team_members.findMany.mockResolvedValue([{ user_id: staffId, team_id: 'team-1', role: 'STAFF' }]);
    service.publicAssignShipper.mockResolvedValue({ ok: true });
  });

  it('blocks anonymous legacy assignment before the service can mutate', async () => {
    await request(app.getHttpServer()).post('/api/public/shipments/assign').send(payload).expect(401);
    expect(service.publicAssignShipper).not.toHaveBeenCalled();
  });
  it('uses the authoritative DB actor and team context despite a legacy claim or spoofed body', async () => {
    await request(app.getHttpServer()).post('/api/public/shipments/assign').set('Authorization', token()).send({ ...payload, user: { id: targetId, role: 'ADMIN' } }).expect(201, { ok: true });
    expect(service.publicAssignShipper).toHaveBeenCalledWith(actor, { teamIds: ['team-1'], rolesByTeam: { 'team-1': 'STAFF' } }, 'IT-1', targetId);
  });
  it('rejects staff without a valid team and malformed assignee IDs', async () => {
    prisma.team_members.findMany.mockResolvedValue([]);
    await request(app.getHttpServer()).post('/api/public/shipments/assign').set('Authorization', token()).send(payload).expect(403);
    prisma.team_members.findMany.mockResolvedValue([{ user_id: staffId, team_id: 'team-1', role: 'STAFF' }]);
    await request(app.getHttpServer()).post('/api/public/shipments/assign').set('Authorization', token()).send({ ...payload, shipper_id: 'invalid' }).expect(400);
    expect(service.publicAssignShipper).not.toHaveBeenCalled();
  });
});

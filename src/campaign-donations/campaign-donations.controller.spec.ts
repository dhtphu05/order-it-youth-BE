import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import {
  AdminCampaignDonationsController,
  CampaignDonationsController,
} from './campaign-donations.controller';
import { CampaignDonationsRateLimitGuard } from './campaign-donations-rate-limit.guard';
import { CampaignDonationsService } from './campaign-donations.service';
import { PrismaService } from '../prisma/prisma.service';

const publicPath = '/api/campaigns/2027/donations';
const adminPath = '/api/admin/campaigns/2027/donations';
const jwtSecret = 'synthetic-campaign-donation-controller-test';
const actor = randomUUID();
const staffActor = randomUUID();
const donationId = randomUUID();
const receipt = { id: donationId, amount: 5_000, status: 'PENDING' };
const ledgerPage = {
  data: [{ confirmedDate: '2027-01-02', amount: 5_000 }],
  meta: { page: 2, limit: 10, total: 11, pages: 2, totalAmount: 55_000 },
};
const service = {
  create: jest.fn(() => receipt),
  getStatus: jest.fn(() => ({
    amount: 5_000,
    transferCode: 'XTN27TEST',
    status: 'PENDING',
  })),
  list: jest.fn(() => ({ data: [] })),
  getLedger: jest.fn(() => ledgerPage),
  confirm: jest.fn(() => ({ status: 'CONFIRMED' })),
};

let app: INestApplication;
const jwt = new JwtService({
  secret: jwtSecret,
  signOptions: { expiresIn: '1h' },
});
const authorize = (role: 'ADMIN' | 'STAFF') =>
  `Bearer ${jwt.sign({ sub: role === 'ADMIN' ? actor : staffActor, role })}`;
const http = () => request(app.getHttpServer() as Server);

beforeAll(async () => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    JWT_SECRET: jwtSecret,
  });
  const module = await Test.createTestingModule({
    controllers: [
      CampaignDonationsController,
      AdminCampaignDonationsController,
    ],
    providers: [
      CampaignDonationsRateLimitGuard,
      { provide: CampaignDonationsService, useValue: service },
      {
        provide: PrismaService,
        useValue: {
          users: {
            findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
              if (where.id !== actor && where.id !== staffActor) return null;
              return {
                id: where.id,
                full_name: 'Tài khoản hiện tại',
                email: `${where.id}@example.test`,
                phone: null,
                role: where.id === actor ? 'ADMIN' : 'STAFF',
              };
            }),
          },
        },
      },
    ],
  }).compile();
  app = module.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
});

afterAll(async () => {
  await app?.close();
  jest.restoreAllMocks();
});

afterEach(() => jest.clearAllMocks());

it('validates integer VND before creating a campaign receipt', async () => {
  for (const amount of [4_999, 5_000.1, '5000', 2_147_483_648]) {
    await http()
      .post(publicPath)
      .set('Idempotency-Key', randomUUID())
      .send({ donorType: 'guest', amount })
      .expect(400);
  }
  expect(service.create).not.toHaveBeenCalled();
  const key = randomUUID();
  await http()
    .post(publicPath)
    .set('Idempotency-Key', key)
    .send({ donorType: 'guest', amount: 5_000, campaignYear: 2026 })
    .expect('Cache-Control', 'no-store')
    .expect(201, receipt);
  expect(service.create).toHaveBeenCalledWith(key, {
    donorType: 'guest',
    amount: 5_000,
  });
});

it('reads a receipt using the authorization header and marks the response private', async () => {
  await http()
    .get(`${publicPath}/${donationId}`)
    .set('Authorization', 'Bearer receipt-token-from-client')
    .expect('Cache-Control', 'no-store')
    .expect(200, {
      amount: 5_000,
      transferCode: 'XTN27TEST',
      status: 'PENDING',
    });
  expect(service.getStatus).toHaveBeenCalledWith(
    donationId,
    'Bearer receipt-token-from-client',
  );
});

it('reads the public 2027 ledger without a receipt token and validates pagination', async () => {
  const ledgerPath = `${publicPath}/ledger`;
  await http().get(`${ledgerPath}?page=0`).expect(400);
  await http().get(`${ledgerPath}?limit=101`).expect(400);
  expect(service.getLedger).not.toHaveBeenCalled();
  await http()
    .get(`${ledgerPath}?page=2&limit=10&status=PENDING&search=private`)
    .expect('Cache-Control', 'no-store')
    .expect(200, ledgerPage);
  expect(service.getLedger).toHaveBeenCalledWith({ page: 2, limit: 10 });
  expect(service.getStatus).not.toHaveBeenCalled();
});

it('blocks unauthenticated and non-admin reconciliation', async () => {
  const confirmPath = `${adminPath}/${donationId}/confirm`;
  await http().get(adminPath).expect(401);
  await http().post(confirmPath).expect(401);
  await http()
    .get(adminPath)
    .set('Authorization', authorize('STAFF'))
    .expect(403);
  await http()
    .post(confirmPath)
    .set('Authorization', authorize('STAFF'))
    .expect(403);
  expect(service.list).not.toHaveBeenCalled();
  expect(service.confirm).not.toHaveBeenCalled();
});

it('forwards reconciled amounts and the authenticated admin instead of caller-supplied identity', async () => {
  const evidence = {
    amount: 5_000,
    transferCode: 'XTN27TEST',
    bankTransactionRef: 'T0001',
  };
  await http()
    .get(`${adminPath}?status=PENDING&page=2&limit=10`)
    .set('Authorization', authorize('ADMIN'))
    .expect('Cache-Control', 'no-store')
    .expect(200);
  expect(service.list).toHaveBeenCalledWith({
    status: 'PENDING',
    page: 2,
    limit: 10,
  });
  await http()
    .post(`${adminPath}/${donationId}/confirm`)
    .set('Authorization', authorize('ADMIN'))
    .send({ ...evidence, confirmedBy: randomUUID() })
    .expect('Cache-Control', 'no-store')
    .expect(200, { status: 'CONFIRMED' });
  expect(service.confirm).toHaveBeenCalledWith(donationId, evidence, actor);
});

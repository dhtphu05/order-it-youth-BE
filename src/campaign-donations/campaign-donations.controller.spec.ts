import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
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
  data: [
    {
      confirmedDate: '2027-01-02',
      transferDate: '2027-01-01',
      amount: 5_000,
      donorDisplayName: '*** Lan',
    },
  ],
  meta: { page: 2, limit: 10, total: 11, pages: 2, totalAmount: 55_000 },
};
const ledgerSearchPage = {
  data: [
    {
      confirmedAt: '2027-01-02T10:00:00.000Z',
      confirmedDate: '2027-01-02',
      transferDate: '2027-01-01',
      amount: 5_000,
      donorDisplayName: '*** Lan',
    },
  ],
  meta: { page: 2, limit: 10, total: 11, pages: 2, totalAmount: 55_000 },
};
const service = {
  getConfig: jest.fn(() => ({
    enabled: true,
    minAmount: 5_000,
    studentEmailSupported: true,
  })),
  create: jest.fn(() => receipt),
  getStatus: jest.fn(() => ({
    amount: 5_000,
    transferCode: 'XTN27TEST',
    status: 'PENDING',
  })),
  list: jest.fn(() => ({ data: [] })),
  exportDonations: jest.fn(() => Buffer.from('workbook')),
  getLedger: jest.fn(() => ledgerPage),
  searchLedger: jest.fn(() => ledgerSearchPage),
  confirm: jest.fn(() => ({ status: 'CONFIRMED' })),
  remove: jest.fn(),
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

it('exports typed OpenAPI responses for clients creating and reconciling donations', () => {
  const config = new DocumentBuilder()
    .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'admin-jwt')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer' },
      'campaign-donation-receipt',
    )
    .build();
  const { paths, components } = SwaggerModule.createDocument(app, config);
  const create = paths[publicPath].post!;
  const status = paths[`${publicPath}/{id}`].get!;
  const ledgerSearch = paths[`${publicPath}/ledger/search`]?.post;
  const confirm = paths[`${adminPath}/{id}/confirm`].post!;

  expect(create.responses['201']).toMatchObject({
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/CampaignDonationReceiptDto' },
      },
    },
  });
  expect(status.responses['200']).toMatchObject({
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/CampaignDonationStatusDto' },
      },
    },
  });
  expect(confirm.responses['200']).toMatchObject({
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/AdminCampaignDonationDto' },
      },
    },
  });
  expect(ledgerSearch?.requestBody).toMatchObject({
    required: true,
    content: {
      'application/json': {
        schema: {
          $ref: '#/components/schemas/CampaignDonationLedgerSearchDto',
        },
      },
    },
  });
  expect(ledgerSearch?.responses['200']).toMatchObject({
    content: {
      'application/json': {
        schema: {
          $ref: '#/components/schemas/CampaignDonationLedgerSearchResultDto',
        },
      },
    },
  });
  expect(components?.schemas?.CampaignDonationConfigDto).toMatchObject({
    properties: { studentEmailSupported: { type: 'boolean' } },
  });
  expect(components?.schemas?.CreateCampaignDonationDto).toMatchObject({
    properties: { studentEmail: { format: 'email', maxLength: 254 } },
  });
  expect(components?.schemas?.AdminCampaignDonationDto).toMatchObject({
    properties: { studentEmail: { format: 'email', nullable: true } },
  });
  for (const schema of [
    'CampaignDonationReceiptDto',
    'CampaignDonationStatusDto',
    'CampaignDonationLedgerRowDto',
    'CampaignDonationLedgerSearchRowDto',
  ]) {
    expect(components?.schemas?.[schema]).toBeDefined();
    expect(components?.schemas?.[schema]).not.toHaveProperty(
      'properties.studentEmail',
    );
  }
  expect(confirm.security).toEqual([{ 'admin-jwt': [] }]);
  expect(status.security).toEqual([{ 'campaign-donation-receipt': [] }]);
  expect(components?.schemas?.CampaignDonationStatusDto).toMatchObject({
    required: ['transferCode', 'amount', 'status'],
    properties: { transferContent: { type: 'string', maxLength: 95 } },
  });
});

describe('admin donation Excel export', () => {
  const path = `${adminPath}/export.xlsx`;

  it('requires an administrator and rejects invalid or repeated statuses', async () => {
    await http().get(path).expect(401);
    await http().get(path).set('Authorization', authorize('STAFF')).expect(403);
    for (const status of ['INVALID', '', ['PENDING', 'CONFIRMED']]) {
      await http()
        .get(path)
        .set('Authorization', authorize('ADMIN'))
        .query({ status })
        .expect(400);
    }
    expect(service.exportDonations).not.toHaveBeenCalled();
  });

  it.each([{}, { status: 'CONFIRMED' }, { status: 'PENDING' }])(
    'downloads a private workbook for %j without table filters',
    async (scope) => {
      await http()
        .get(path)
        .set('Authorization', authorize('ADMIN'))
        .query({ ...scope, page: 2, limit: 1, search: 'ignored' })
        .expect('Cache-Control', 'private, no-store')
        .expect('Content-Disposition', /attachment;.*ung-ho-2027.*\.xlsx/)
        .expect(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        .expect(200);
      expect(service.exportDonations).toHaveBeenCalledWith(scope);
    },
  );
});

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

it('accepts and trims optional student email for certificate delivery', async () => {
  await http()
    .get(`${publicPath}/config`)
    .expect('Cache-Control', 'no-store')
    .expect(200, {
      enabled: true,
      minAmount: 5_000,
      studentEmailSupported: true,
    });

  const key = randomUUID();
  await http()
    .post(publicPath)
    .set('Idempotency-Key', key)
    .send({
      donorType: 'student',
      amount: 5_000,
      studentEmail: '  sv.certificate@example.test  ',
    })
    .expect(201, receipt);
  expect(service.create).toHaveBeenCalledWith(key, {
    donorType: 'student',
    amount: 5_000,
    studentEmail: 'sv.certificate@example.test',
  });
});

it('rejects invalid and oversized student email', async () => {
  for (const studentEmail of [
    'not-an-email',
    '   ',
    5000,
    null,
    'a'.repeat(255) + '@example.test',
  ]) {
    await http()
      .post(publicPath)
      .set('Idempotency-Key', randomUUID())
      .send({ donorType: 'student', amount: 5_000, studentEmail })
      .expect(400);
  }
  expect(service.create).not.toHaveBeenCalled();
});

it('allows older student clients to omit student email', async () => {
  const key = randomUUID();
  await http()
    .post(publicPath)
    .set('Idempotency-Key', key)
    .send({ donorType: 'student', amount: 5_000 })
    .expect(201, receipt);
  expect(service.create).toHaveBeenCalledWith(key, {
    donorType: 'student',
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

it('uses a JSON body to search the public ledger and returns the masked page', async () => {
  await http()
    .post(`${publicPath}/ledger/search`)
    .send({ search: '  Nguyễn Thị Lan  ', page: 2, limit: 10 })
    .expect('Cache-Control', 'no-store')
    .expect(200, ledgerSearchPage);
  expect(service.searchLedger).toHaveBeenCalledWith({
    search: '  Nguyễn Thị Lan  ',
    page: 2,
    limit: 10,
  });
  expect(service.getLedger).not.toHaveBeenCalled();
});

it('rejects invalid public ledger lookups without echoing them', async () => {
  const ledgerSearchPath = `${publicPath}/ledger/search`;
  for (const body of [
    {},
    { search: null },
    { search: 231234567 },
    { search: '   ' },
    { search: '  A  ' },
    { search: 'Nguyễn\nThị Lan' },
    { search: '\u202eNguyễn Lan' },
    { search: '%%' },
    { search: 'Nguyễn'.repeat(22) + ' Lan' },
    { search: '231234567', page: 0 },
    { search: '231234567', limit: 101 },
  ]) {
    const response = await http().post(ledgerSearchPath).send(body).expect(400);
    if (typeof body.search === 'string' && body.search.trim().length > 0) {
      expect(response.text).not.toContain(JSON.stringify(body.search));
    }
  }
  expect(service.searchLedger).not.toHaveBeenCalled();
});

it('accepts official student IDs in public ledger lookups', async () => {
  await http()
    .post(`${publicPath}/ledger/search`)
    .send({ search: 'it_123456' })
    .expect(200, ledgerSearchPage);
  expect(service.searchLedger).toHaveBeenCalledWith({ search: 'it_123456' });
});

it('enforces the public ledger search rate limit', async () => {
  const time = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  try {
    for (let index = 0; index < 20; index += 1) {
      await http()
        .post(`${publicPath}/ledger/search`)
        .send({ search: '231234567' })
        .expect(200);
    }
    await http()
      .post(`${publicPath}/ledger/search`)
      .send({ search: '231234567' })
      .expect('Retry-After', '60')
      .expect(429);
  } finally {
    time.mockRestore();
  }
});

it('blocks unauthenticated and non-admin reconciliation', async () => {
  const confirmPath = `${adminPath}/${donationId}/confirm`;
  await http().get(adminPath).expect(401);
  await http().post(confirmPath).expect(401);
  await http().delete(`${adminPath}/${donationId}`).expect(401);
  await http()
    .get(adminPath)
    .set('Authorization', authorize('STAFF'))
    .expect(403);
  await http()
    .post(confirmPath)
    .set('Authorization', authorize('STAFF'))
    .expect(403);
  await http()
    .delete(`${adminPath}/${donationId}`)
    .set('Authorization', authorize('STAFF'))
    .expect(403);
  expect(service.list).not.toHaveBeenCalled();
  expect(service.confirm).not.toHaveBeenCalled();
  expect(service.remove).not.toHaveBeenCalled();
});

it('accepts an admin confirmation without a bank statement body', async () => {
  await http()
    .post(`${adminPath}/${donationId}/confirm`)
    .set('Authorization', authorize('ADMIN'))
    .expect(200, { status: 'CONFIRMED' });
  expect(service.confirm).toHaveBeenCalledWith(donationId, {}, actor);
});

it('rejects an unknown-only body instead of treating it as a manual confirmation', async () => {
  await http()
    .post(`${adminPath}/${donationId}/confirm`)
    .set('Authorization', authorize('ADMIN'))
    .send({ amountVnd: 5000, bankReference: 'SAMPLE' })
    .expect(400);
  expect(service.confirm).not.toHaveBeenCalled();
});

it('forwards a date-only confirmation request from an admin', async () => {
  const input = { transferDate: '2028-02-29' };
  await http()
    .post(`${adminPath}/${donationId}/confirm`)
    .set('Authorization', authorize('ADMIN'))
    .send(input)
    .expect(200);
  expect(service.confirm).toHaveBeenCalledWith(donationId, input, actor);
});

it('rejects invalid transfer dates and unknown statement fields in a date-only request', async () => {
  for (const input of [
    { transferDate: null },
    { transferDate: '2027-02-29' },
    { transferDate: '2027-01-01\n' },
    { transferDate: '2027-01-01T00:00:00Z' },
    { transferDate: '2027-01-01', bankReference: 'SAMPLE' },
  ]) {
    await http()
      .post(`${adminPath}/${donationId}/confirm`)
      .set('Authorization', authorize('ADMIN'))
      .send(input)
      .expect(400);
  }
  expect(service.confirm).not.toHaveBeenCalled();
});

it('rejects partial bank evidence and removes by authenticated admin', async () => {
  await http()
    .post(`${adminPath}/${donationId}/confirm`)
    .set('Authorization', authorize('ADMIN'))
    .send({ bankTransactionRef: 'SAMPLE' })
    .expect(400);
  expect(service.confirm).not.toHaveBeenCalled();
  await http()
    .delete(`${adminPath}/${donationId}`)
    .set('Authorization', authorize('ADMIN'))
    .expect('Cache-Control', 'no-store')
    .expect(204);
  expect(service.remove).toHaveBeenCalledWith(donationId, actor);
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

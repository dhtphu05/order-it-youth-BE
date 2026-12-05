import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { AdminSaleCredentialsController } from './admin-sale-credentials.controller';
import { PublicSalesController } from './public-sales.controller';
import { PublicSalesService } from './public-sales.service';
import { SaleCredentialsService } from './sale-credentials.service';
import { PrismaService } from '../prisma/prisma.service';

const memberId = '11111111-1111-4111-8111-111111111111';
const variantId = '22222222-2222-4222-8222-222222222222';
const adminId = '33333333-3333-4333-8333-333333333333';
const staffId = '55555555-5555-4555-8555-555555555555';
const jwtSecret = 'test-only-admin-jwt-secret';

function jwt(role: string, subject = role === 'ADMIN' ? adminId : staffId) {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      sub: subject,
      role,
      exp: Math.floor(Date.now() / 1000) + 300,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `Bearer ${header}.${body}.${signature}`;
}

describe('Public sales and admin credential HTTP boundaries', () => {
  let app: INestApplication;
  let originalJwtSecret: string | undefined;
  const credentials = {
    list: jest.fn(),
    rotate: jest.fn(),
    revoke: jest.fn(),
  };
  const sales = { checkout: jest.fn() };
  const prisma = { users: { findUnique: jest.fn() } };
  const payload = () => ({
    customer_name: 'Nguyễn Văn A',
    seller_code: 'K7M9X',
    idem_key: '44444444-4444-4444-8444-444444444444',
    items: [{ variant_id: variantId, quantity: 2, price_version: 1700000000 }],
  });

  beforeAll(async () => {
    originalJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = jwtSecret;
    const module = await Test.createTestingModule({
      controllers: [AdminSaleCredentialsController, PublicSalesController],
      providers: [
        { provide: SaleCredentialsService, useValue: credentials },
        { provide: PublicSalesService, useValue: sales },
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
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => {
        if (where.id !== adminId && where.id !== staffId) return null;
        return {
          id: where.id,
          full_name: 'Tài khoản hiện tại',
          email: `${where.id}@example.test`,
          phone: null,
          role: where.id === adminId ? 'ADMIN' : 'STAFF',
        };
      },
    );
    credentials.list.mockResolvedValue({ data: [], total: 0 });
    credentials.rotate.mockResolvedValue({
      member_id: memberId,
      code: 'K7M9X',
      status: 'ACTIVE',
    });
    credentials.revoke.mockResolvedValue({
      member_id: memberId,
      status: 'REVOKED',
    });
    sales.checkout.mockResolvedValue({
      order: { code: 'SALE-123' },
      payment: {
        amount_vnd: 40000,
        transfer_content: 'NguyenVanA_GayquyXTN2027_SALE-123',
      },
      seller: { name: 'TNV Một', team_name: 'Đội Một' },
    });
  });

  it.each([
    ['get', '/api/admin/sale-credentials'],
    ['post', `/api/admin/sale-credentials/${memberId}/rotate`],
    ['delete', `/api/admin/sale-credentials/${memberId}`],
  ] as const)(
    'requires actual JWT authentication for admin %s',
    async (method, url) => {
      await request(app.getHttpServer())[method](url).expect(401);
      expect(credentials.list).not.toHaveBeenCalled();
      expect(credentials.rotate).not.toHaveBeenCalled();
      expect(credentials.revoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['get', '/api/admin/sale-credentials'],
    ['post', `/api/admin/sale-credentials/${memberId}/rotate`],
    ['delete', `/api/admin/sale-credentials/${memberId}`],
  ] as const)('rejects non-admin roles for admin %s', async (method, url) => {
    await request(app.getHttpServer())
      [method](url)
      .set('Authorization', jwt('STAFF'))
      .expect(403);
  });

  it('allows an admin to list status and rotate/revoke a membership code', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/sale-credentials')
      .set('Authorization', jwt('ADMIN'))
      .expect(200, { data: [], total: 0 });
    await request(app.getHttpServer())
      .post(`/api/admin/sale-credentials/${memberId}/rotate`)
      .set('Authorization', jwt('ADMIN'))
      .expect(201, { member_id: memberId, code: 'K7M9X', status: 'ACTIVE' });
    await request(app.getHttpServer())
      .delete(`/api/admin/sale-credentials/${memberId}`)
      .set('Authorization', jwt('ADMIN'))
      .expect(200, { member_id: memberId, status: 'REVOKED' });
    expect(credentials.rotate).toHaveBeenCalledWith(memberId, adminId);
    expect(credentials.revoke).toHaveBeenCalledWith(memberId, adminId);
  });

  it('rejects a formerly administrative token after its account is demoted', async () => {
    await request(app.getHttpServer())
      .post(`/api/admin/sale-credentials/${memberId}/rotate`)
      .set('Authorization', jwt('ADMIN', staffId))
      .expect(403);
    expect(credentials.rotate).not.toHaveBeenCalled();
  });

  it('rejects an otherwise valid token after account deletion', async () => {
    prisma.users.findUnique.mockResolvedValue(null);
    await request(app.getHttpServer())
      .get('/api/admin/sale-credentials')
      .set('Authorization', jwt('ADMIN'))
      .expect(401);
    expect(credentials.list).not.toHaveBeenCalled();
  });

  it('validates admin member UUIDs before attempting writes', async () => {
    await request(app.getHttpServer())
      .post('/api/admin/sale-credentials/not-a-uuid/rotate')
      .set('Authorization', jwt('ADMIN'))
      .expect(400);
    expect(credentials.rotate).not.toHaveBeenCalled();
  });

  it('accepts a public cash checkout without JWT and strips client identity overrides', async () => {
    const body = {
      ...payload(),
      seller_user_id: adminId,
      team_id: memberId,
      mark_paid: true,
      payment_method: 'CASH',
    };
    const response = await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send(body)
      .expect(201);

    expect(sales.checkout).toHaveBeenCalledWith({
      ...payload(),
      payment_method: 'CASH',
    });
    expect(response.body.seller).toEqual({
      name: 'TNV Một',
      team_name: 'Đội Một',
    });
    expect(JSON.stringify(response.body)).not.toContain('K7M9X');
  });

  it('accepts explicit VietQR without requiring a phone or delivery address', async () => {
    await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send({ ...payload(), payment_method: 'VIETQR' })
      .expect(201);
    expect(sales.checkout).toHaveBeenCalledWith({
      ...payload(),
      payment_method: 'VIETQR',
    });
  });

  it('accepts and normalizes an optional customer phone', async () => {
    await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send({ ...payload(), customer_phone: '  +84 (90) 123-4567  ' })
      .expect(201);

    expect(sales.checkout).toHaveBeenCalledWith({
      ...payload(),
      customer_phone: '+84901234567',
    });
  });

  it('treats a blank customer phone like a missing phone', async () => {
    await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send({ ...payload(), customer_phone: '  ' })
      .expect(201);

    expect(sales.checkout.mock.calls[0][0].customer_phone).toBeUndefined();
  });

  it.each([
    [
      'unsupported payment method',
      () => ({ ...payload(), payment_method: 'MANUAL_TRANSFER' }),
    ],
    [
      'unknown payment method',
      () => ({ ...payload(), payment_method: 'OTHER' }),
    ],
    ['blank customer name', () => ({ ...payload(), customer_name: '   ' })],
    [
      'invalid customer phone',
      () => ({ ...payload(), customer_phone: '090ABC' }),
    ],
    [
      'numeric customer phone',
      () => ({ ...payload(), customer_phone: 901234567 }),
    ],
    ['missing seller code', () => ({ ...payload(), seller_code: undefined })],
    ['missing idempotency key', () => ({ ...payload(), idem_key: undefined })],
    ['empty cart', () => ({ ...payload(), items: [] })],
    [
      'zero quantity',
      () => ({ ...payload(), items: [{ ...payload().items[0], quantity: 0 }] }),
    ],
    [
      'missing variant and combo',
      () => ({
        ...payload(),
        items: [{ quantity: 1, price_version: 1700000000 }],
      }),
    ],
    [
      'both variant and combo',
      () => ({
        ...payload(),
        items: [{ ...payload().items[0], combo_id: memberId }],
      }),
    ],
    [
      'customer name over 60 characters',
      () => ({ ...payload(), customer_name: 'A'.repeat(61) }),
    ],
    [
      'cart over 50 items',
      () => ({
        ...payload(),
        items: Array.from({ length: 51 }, () => ({ ...payload().items[0] })),
      }),
    ],
    [
      'unsafe integer quantity',
      () => ({
        ...payload(),
        items: [
          { ...payload().items[0], quantity: Number.MAX_SAFE_INTEGER + 1 },
        ],
      }),
    ],
  ])('rejects %s before checkout', async (_, makeBody) => {
    await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .set('X-Forwarded-For', '203.0.113.42')
      .send(makeBody())
      .expect(400);
    expect(sales.checkout).not.toHaveBeenCalled();
  });

  it('limits repeated public attempts before invoking checkout', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      const response = await request(app.getHttpServer())
        .post('/api/public/sales/checkout')
        .set('X-Forwarded-For', `198.51.100.${i + 1}`)
        .send(payload());
      statuses.push(response.status);
    }
    expect(statuses).toContain(429);
    expect(sales.checkout.mock.calls.length).toBeLessThan(25);
  });
});

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { PrismaService } from '../prisma/prisma.service';

const userId = '11111111-1111-4111-8111-111111111111';
const variantId = '22222222-2222-4222-8222-222222222222';
const TEST_JWT_SECRET = 'checkout-boundary-test-secret';
const authorization = () => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      role: 'STAFF',
      exp: Math.floor(Date.now() / 1000) + 300,
    }),
  ).toString('base64url');
  return `Bearer ${header}.${payload}.${createHmac('sha256', TEST_JWT_SECRET).update(`${header}.${payload}`).digest('base64url')}`;
};

describe('Ordinary checkout HTTP creator boundary', () => {
  let app: INestApplication;
  let previousSecret: string | undefined;
  const service = {
    checkout: jest.fn(),
    getPaymentIntent: jest.fn(),
    getPaymentQr: jest.fn(),
  };
  const prisma = { users: { findUnique: jest.fn() } };
  const payload = () => ({
    idem_scope: 'checkout',
    idem_key: 'attempt-1',
    items: [{ variant_id: variantId, quantity: 1, price_version: 1 }],
  });

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const module = await Test.createTestingModule({
      controllers: [OrdersController],
      providers: [
        { provide: OrdersService, useValue: service },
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
    await app.close();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({
      id: userId,
      full_name: 'Người tạo',
      phone: null,
      email: 'staff@example.test',
      role: 'STAFF',
    });
    service.checkout.mockResolvedValue({
      code: 'ORD-1',
      created_by_user_id: userId,
    });
    service.getPaymentIntent.mockResolvedValue({
      order_code: 'ORD-1',
      payment_status: 'PENDING',
    });
    service.getPaymentQr.mockResolvedValue(Buffer.from('persisted-order-qr'));
  });

  it('requires authentication and never calls checkout for an anonymous customer', async () => {
    await request(app.getHttpServer())
      .post('/api/orders/checkout')
      .send(payload())
      .expect(401);
    expect(service.checkout).not.toHaveBeenCalled();
  });

  it('forwards the authenticated actor separately and strips spoofed body identity', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/orders/checkout')
      .set('Authorization', authorization())
      .send({
        ...payload(),
        created_by_user_id: variantId,
        actor_id: variantId,
      })
      .expect(201);
    expect(response.body.created_by_user_id).toBe(userId);
    expect(service.checkout).toHaveBeenCalledWith(payload(), undefined, {
      userId,
    });
  });

  it('rejects an authenticated subject that no longer exists', async () => {
    prisma.users.findUnique.mockResolvedValue(null);
    await request(app.getHttpServer())
      .post('/api/orders/checkout')
      .set('Authorization', authorization())
      .send(payload())
      .expect(401);
    expect(service.checkout).not.toHaveBeenCalled();
  });

  it('keeps existing payment instructions publicly readable', async () => {
    const response = await request(app.getHttpServer()).get(
      '/api/orders/ORD-1/payment-intent',
    );
    expect({ status: response.status, body: response.body }).toEqual({
      status: 200,
      body: { order_code: 'ORD-1', payment_status: 'PENDING' },
    });
    expect(service.getPaymentIntent).toHaveBeenCalledWith('ORD-1');
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
  });

  it('keeps public QR images downloadable with private no-store response headers', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/orders/ORD-1/payment-qr.png')
      .expect(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toBe(
      'inline; filename="vietqr-ORD-1.png"',
    );
    expect(response.body.toString()).toBe('persisted-order-qr');
    expect(service.getPaymentQr).toHaveBeenCalledWith('ORD-1');
    expect(prisma.users.findUnique).not.toHaveBeenCalled();
  });
});

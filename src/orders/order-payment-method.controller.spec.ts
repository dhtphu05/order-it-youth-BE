import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { OrderPaymentMethodController } from './order-payment-method.controller';
import { OrderPaymentMethodService } from './order-payment-method.service';

const actorId = '771188b2-223b-47f0-b6cd-e416b97aa82d';
const otherId = '881188b2-223b-47f0-b6cd-e416b97aa82d';
const orderId = '5d8f1b81-3ce1-453c-b1c5-bf831933ec93';
const teamId = '35563659-711b-42d0-9997-abdd35c005f0';
const secret = 'payment-method-http-synthetic-secret';
const route = '/api/orders/QRA123/payment-method';

describe('order payment method HTTP boundaries', () => {
  let app: INestApplication;
  let originalSecret: string | undefined;
  let order: any;
  let actor: any;
  let membership: any;
  const token = `Bearer ${new JwtService({ secret }).sign({ sub: actorId, role: 'ADMIN' })}`;
  const db: any = {
    users: { findUnique: jest.fn() },
    orders: { findUnique: jest.fn(), update: jest.fn() },
    team_members: { findFirst: jest.fn() },
    shipments: { findUnique: jest.fn() },
    warehouse_batch_orders: { findUnique: jest.fn() },
    audit_logs: { create: jest.fn() },
    payments: { create: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  beforeAll(async () => {
    originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    const module = await Test.createTestingModule({
      controllers: [OrderPaymentMethodController],
      providers: [
        OrderPaymentMethodService,
        { provide: PrismaService, useValue: db },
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
    actor = { id: actorId, role: 'STAFF' };
    membership = { role: 'STAFF' };
    order = {
      id: orderId,
      code: 'QRA123',
      team_id: teamId,
      created_by_user_id: actorId,
      seller_user_id: null,
      payment_method: 'VIETQR',
      payment_status: 'SUCCESS',
      order_status: 'FULFILLED',
      deleted_at: null,
      stock_restored_at: null,
      grand_total_vnd: 41000,
      payment_reference: 'Keep unchanged',
    };
    db.users.findUnique.mockImplementation(async () => actor);
    db.orders.findUnique.mockImplementation(async () => order);
    db.orders.update.mockImplementation(async ({ data }) =>
      Object.assign(order, data),
    );
    db.team_members.findFirst.mockImplementation(async () => membership);
    db.shipments.findUnique.mockResolvedValue(null);
    db.warehouse_batch_orders.findUnique.mockResolvedValue(null);
    db.audit_logs.create.mockResolvedValue({});
    db.$queryRaw.mockImplementation(async (sql) => {
      const query = sql.join('');
      if (query.includes('FROM users')) return actor ? [actor] : [];
      if (query.includes('FROM team_members'))
        return membership ? [membership] : [];
      return order ? [{ id: orderId }] : [];
    });
    db.$transaction.mockImplementation(async (operation) => operation(db));
  });

  it('blocks anonymous metadata reads and writes before querying any order', async () => {
    await request(app.getHttpServer()).get(route).expect(401);
    await request(app.getHttpServer())
      .patch(route)
      .send({ payment_method: 'CASH', expected_payment_method: 'VIETQR' })
      .expect(401);
    expect(db.orders.findUnique).not.toHaveBeenCalled();
  });

  it('returns metadata and relabels a paid delivered order without changing financial state', async () => {
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', token)
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect({ payment_method: 'VIETQR', can_edit: true });
    const before = structuredClone(order);
    await request(app.getHttpServer())
      .patch(route)
      .set('Authorization', token)
      .send({ payment_method: 'CASH', expected_payment_method: 'VIETQR' })
      .expect(200)
      .expect({ payment_method: 'CASH', can_edit: true });
    expect(order).toEqual({ ...before, payment_method: 'CASH' });
    expect(db.payments.create).not.toHaveBeenCalled();
  });

  it('uses current database access rather than a stale admin JWT claim', async () => {
    order.created_by_user_id = otherId;
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', token)
      .expect(200)
      .expect({ payment_method: 'VIETQR', can_edit: false });
    await request(app.getHttpServer())
      .patch(route)
      .set('Authorization', token)
      .send({ payment_method: 'CASH', expected_payment_method: 'VIETQR' })
      .expect(403);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it('hides metadata and writes outside the active team', async () => {
    membership = null;
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', token)
      .expect(404);
    await request(app.getHttpServer())
      .patch(route)
      .set('Authorization', token)
      .send({ payment_method: 'CASH', expected_payment_method: 'VIETQR' })
      .expect(404);
    expect(db.orders.update).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { payment_method: 'CASH' },
    { expected_payment_method: 'VIETQR' },
    { payment_method: 'OTHER', expected_payment_method: 'VIETQR' },
    { payment_method: 'MANUAL_TRANSFER', expected_payment_method: 'VIETQR' },
    { payment_method: null, expected_payment_method: 'VIETQR' },
    { payment_method: 'CASH', expected_payment_method: null },
    { payment_method: 'CASH', expected_payment_method: 'OTHER' },
    { payment_method: ['CASH'], expected_payment_method: 'VIETQR' },
  ])(
    'rejects invalid relabel payload %j before business execution',
    async (input) => {
      await request(app.getHttpServer())
        .patch(route)
        .set('Authorization', token)
        .send(input)
        .expect(400);
      expect(db.orders.findUnique).not.toHaveBeenCalled();
      expect(db.orders.update).not.toHaveBeenCalled();
    },
  );

  it('rejects a stale expected method and a closed order without audit or payment', async () => {
    await request(app.getHttpServer())
      .patch(route)
      .set('Authorization', token)
      .send({
        payment_method: 'CASH',
        expected_payment_method: 'MANUAL_TRANSFER',
      })
      .expect(409);
    order.order_status = 'CANCELLED';
    await request(app.getHttpServer())
      .get(route)
      .set('Authorization', token)
      .expect(200)
      .expect({ payment_method: 'VIETQR', can_edit: false });
    await request(app.getHttpServer())
      .patch(route)
      .set('Authorization', token)
      .send({ payment_method: 'CASH', expected_payment_method: 'VIETQR' })
      .expect(409);
    expect(db.audit_logs.create).not.toHaveBeenCalled();
    expect(db.payments.create).not.toHaveBeenCalled();
  });
});

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { payment_method } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CloudinaryService } from '../src/cloudinary/cloudinary.service';
import { OrdersService } from '../src/orders/orders.service';
import { PayOSService } from '../src/payments/payos.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SaleCredentialsService } from '../src/public-sales/sale-credentials.service';

describe('Public volunteer checkout HTTP flow (e2e)', () => {
  let app: INestApplication;
  const seller = {
    credentialId: 'credential-1',
    credentialDigest: 'test-only-digest',
    memberId: 'member-1',
    sellerUserId: 'seller-1',
    sellerName: 'TNV Một',
    teamId: 'team-1',
    teamName: 'Đội Một',
  };
  const credentials = { resolve: jest.fn() };
  const orders = { checkout: jest.fn(), getPaymentIntent: jest.fn() };
  const payload = () => ({
    customer_name: '  Nguyễn   Văn An ',
    seller_code: 'K7M9X',
    idem_key: '11111111-1111-4111-8111-111111111111',
    items: [
      {
        variant_id: '22222222-2222-4222-8222-222222222222',
        quantity: 2,
        price_version: 1,
      },
    ],
  });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      // Keep AppModule's routes, DTO validation and PublicSalesService wiring;
      // replace persistence and external providers so this suite cannot write data.
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(OrdersService)
      .useValue(orders)
      .overrideProvider(SaleCredentialsService)
      .useValue(credentials)
      .overrideProvider(PayOSService)
      .useValue({})
      .overrideProvider(CloudinaryService)
      .useValue({})
      .overrideProvider(ConfigService)
      .useValue(new ConfigService({ JWT_SECRET: 'e2e-only-jwt-secret' }))
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    credentials.resolve.mockResolvedValue(seller);
    orders.checkout.mockImplementation(async (dto) => ({
      code: 'ABC234',
      full_name: dto.full_name,
      fulfillment_type: dto.fulfillment_type,
      payment_method: dto.payment_method,
      payment_status: 'PENDING',
      grand_total_vnd: 40000,
    }));
    orders.getPaymentIntent.mockImplementation(async (code) => ({
      order_code: code,
      payment_method: orders.checkout.mock.calls[0]?.[0].payment_method,
      amount_vnd: 40000,
      transfer_content: 'VanAn gayquyxtn27 ABC234',
      qr_image_url: `/api/orders/${code}/payment-qr.png`,
      qr_download_url: `/api/orders/${code}/payment-qr.png`,
    }));
  });

  it('defaults an anonymous checkout to VietQR delivery without requiring phone or address', async () => {
    const { body } = await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send(payload())
      .expect(201);

    expect(body.order).toMatchObject({
      payment_method: 'VIETQR',
      fulfillment_type: 'DELIVERY',
    });
    expect(body.payment).toMatchObject({
      payment_method: 'VIETQR',
      qr_image_url: '/api/orders/ABC234/payment-qr.png',
    });
    expect(orders.checkout).toHaveBeenCalledWith(
      expect.objectContaining({ full_name: 'Nguyễn Văn An' }),
      expect.objectContaining({
        ...seller,
        requestHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
    expect(orders.checkout.mock.calls[0][0].phone).toBeUndefined();
  });

  it.each([payment_method.CASH, payment_method.VIETQR])(
    'passes %s and a normalized optional phone through the real checkout service',
    async (method) => {
      const { body } = await request(app.getHttpServer())
        .post('/api/public/sales/checkout')
        .send({
          ...payload(),
          payment_method: method,
          customer_phone: ' +84 (90) 123-4567 ',
        })
        .expect(201);

      expect(orders.checkout).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_method: method,
          fulfillment_type: 'DELIVERY',
          phone: '+84901234567',
        }),
        expect.objectContaining({ sellerUserId: seller.sellerUserId }),
      );
      expect(body.payment).toMatchObject({
        payment_method: method,
        amount_vnd: 40000,
        transfer_content: 'VanAn gayquyxtn27 ABC234',
      });
      expect(orders.getPaymentIntent).toHaveBeenCalledWith('ABC234');
    },
  );

  it('strips unrecognized identity, pickup and paid overrides with the production whitelist', async () => {
    await request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send({
        ...payload(),
        team_id: 'spoofed',
        seller_user_id: 'spoofed',
        fulfillment_type: 'PICKUP_SCHOOL',
        mark_paid: true,
      })
      .expect(201);

    const [dto, context] = orders.checkout.mock.calls[0];
    expect(dto).toMatchObject({
      fulfillment_type: 'DELIVERY',
      payment_method: 'VIETQR',
    });
    expect(dto).not.toHaveProperty('mark_paid');
    expect(dto).not.toHaveProperty('seller_user_id');
    expect(dto).not.toHaveProperty('team_id');
    expect(context.teamId).toBe(seller.teamId);
    expect(context.sellerUserId).toBe(seller.sellerUserId);
  });

  it.each([
    ['unsupported payment method', { payment_method: 'MANUAL_TRANSFER' }],
    ['unknown payment method', { payment_method: 'OTHER' }],
    ['invalid phone', { customer_phone: '090ABC' }],
    ['empty customer name', { customer_name: ' ' }],
    ['empty cart', { items: [] }],
  ])(
    'rejects %s before resolving a seller or creating an order',
    async (_, invalid) => {
      await request(app.getHttpServer())
        .post('/api/public/sales/checkout')
        .send({ ...payload(), ...invalid })
        .expect(400);
      expect(credentials.resolve).not.toHaveBeenCalled();
      expect(orders.checkout).not.toHaveBeenCalled();
      expect(orders.getPaymentIntent).not.toHaveBeenCalled();
    },
  );
});

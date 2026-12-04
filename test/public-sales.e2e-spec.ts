import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import axios from 'axios';
import { sign } from 'jsonwebtoken';
import { randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CheckoutItemDto } from '../src/orders/dto/checkout-order.dto';

const testUrl = process.env.PUBLIC_SALES_TEST_DATABASE_URL;
const secret = 'test-secret-only-for-local-public-sales';

(testUrl ? describe : describe.skip)('Public sales with PostgreSQL', () => {
  let app: INestApplication;
  let db: PrismaService;
  let memberId: string;
  let teamId: string;
  let sellerCode: string;
  let variantId: string;
  let comboId: string;

  const admin = `Bearer ${sign({ role: 'ADMIN' }, secret, { expiresIn: '1h' })}`;
  const item = () => ({
    variant_id: variantId,
    quantity: 1,
    price_version: 1,
    client_price_vnd: 25000,
  });
  const checkout = (items: CheckoutItemDto[] = [item()]) => ({
    customer_name: '  Nguyễn Văn An  ',
    seller_code: sellerCode,
    idem_key: randomUUID(),
    items,
  });
  const post = (body: unknown) =>
    request(app.getHttpServer())
      .post('/api/public/sales/checkout')
      .send(body as object);
  const intentPath = (code: string) => `/api/orders/${code}/payment-intent`;
  const qrPath = (code: string) => `/api/orders/${code}/payment-qr.png`;
  const newCode = () =>
    Array.from(
      { length: 5 },
      () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)],
    ).join('');
  const stock = async () =>
    (await db.product_variants.findUniqueOrThrow({ where: { id: variantId } }))
      .stock;

  beforeAll(async () => {
    const url = new URL(testUrl!);
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      !url.pathname.endsWith('_test')
    ) {
      throw new Error(
        'Use a dedicated loopback PostgreSQL database ending in _test.',
      );
    }
    Object.assign(process.env, {
      DATABASE_URL: testUrl,
      JWT_SECRET: secret,
      SALE_CODE_SECRET: secret,
      PAYMENT_BANK_CODE: '970436',
      PAYMENT_ACCOUNT_NO: '0000000000',
      PAYMENT_ACCOUNT_NAME: 'TEST ONLY',
      PAYOS_CLIENT_ID: 'test',
      PAYOS_API_KEY: 'test',
      PAYOS_CHECKSUM_KEY: 'test',
    });
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    db = app.get(PrismaService);
    const suffix = randomUUID();
    const user = await db.users.create({
      data: {
        full_name: 'TNV thử',
        email: `${suffix}@example.test`,
        password_hash: 'unused',
      },
    });
    const team = await db.teams.create({
      data: { name: 'Đội thử', code: suffix },
    });
    teamId = team.id;
    const member = await db.team_members.create({
      data: { team_id: teamId, user_id: user.id, role: 'MEMBER' },
    });
    memberId = member.id;
    const product = await db.products.create({
      data: { name: 'Túi vải', image_url: '/test-product.png' },
    });
    const variant = await db.product_variants.create({
      data: {
        product_id: product.id,
        sku: 'TUI',
        price_vnd: 25000,
        price_version: 1,
        stock: 10,
      },
    });
    variantId = variant.id;
    const combo = await db.combos.create({
      data: {
        name: 'Combo thử',
        slug: suffix,
        cover_image_url: '/test-combo.png',
        pricing_type: 'SUM_MINUS_AMOUNT',
        amount_off_vnd: 3000,
        price_version: 1,
        components: {
          create: [
            {
              variant_id: variantId,
              quantity: 1,
              unit_price_override_vnd: 22000,
            },
            { variant_id: variantId, quantity: 1 },
          ],
        },
      },
    });
    comboId = combo.id;
    sellerCode = newCode();
    const issued = await request(app.getHttpServer())
      .post(`/api/admin/sale-credentials/${memberId}/rotate`)
      .set('Authorization', admin)
      .send({ seller_code: sellerCode })
      .expect(201);
    expect(issued.body).toEqual({ member_id: memberId, status: 'ACTIVE' });
  });

  beforeEach(async () => {
    await db.sale_code_attempts.deleteMany();
    await db.product_variants.update({
      where: { id: variantId },
      data: { stock: 10, price_vnd: 25000, price_version: 1 },
    });
  });

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
  });

  it('documents the public contract and returns real catalog images, prices and stock', async () => {
    const spec = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .addBearerAuth({ type: 'http', scheme: 'bearer' }, 'admin-jwt')
        .build(),
    );
    expect(
      spec.paths['/api/public/sales/checkout'].post?.responses,
    ).toHaveProperty('429');
    expect(
      spec.paths['/api/orders/{code}/payment-qr.png'].get?.responses['200'],
    ).toMatchObject({
      content: {
        'image/png': { schema: { format: 'binary' } },
        'image/svg+xml': { schema: { format: 'binary' } },
      },
    });
    expect(spec.paths['/api/admin/sale-credentials'].get?.security).toEqual([
      { 'admin-jwt': [] },
    ]);
    const products = await request(app.getHttpServer())
      .get('/api/products')
      .expect(200);
    expect(products.body).toContainEqual(
      expect.objectContaining({
        image_url: '/test-product.png',
        variants: [expect.objectContaining({ id: variantId, stock: 10 })],
      }),
    );
    const combos = await request(app.getHttpServer())
      .get('/api/combos')
      .expect(200);
    expect(combos.body).toContainEqual(
      expect.objectContaining({
        id: comboId,
        image_url: '/test-combo.png',
        computed_price_vnd: 44000,
        stock: 5,
      }),
    );
  });

  it('creates a correctly attributed product order and uses the same saved intent for QR and confirmation', async () => {
    const result = await post(checkout()).expect(201);
    const { order, payment, seller } = result.body;
    expect(order).toMatchObject({
      full_name: 'Nguyễn Văn An',
      grand_total_vnd: 25000,
      payment_status: 'PENDING',
      team: { id: teamId },
      items: [{ title: 'Túi vải', quantity: 1 }],
    });
    expect(seller).toEqual({ name: 'TNV thử', team_name: 'Đội thử' });
    expect(result.body).not.toHaveProperty('seller_code');
    expect(payment).toMatchObject({
      is_public_sale: true,
      amount_vnd: 25000,
      transfer_content: `VanAn gayquyxtn27 ${order.code}`,
      bank: { account_no: '0000000000' },
    });
    const saved = await db.orders.findUniqueOrThrow({
      where: { code: order.code },
      include: { payments: true, public_sale: true },
    });
    expect(saved.public_sale?.seller_user_id).toBeTruthy();
    expect(saved.payments).toMatchObject([
      {
        amount_vnd: 25000,
        status: 'PENDING',
        reference_code: payment.transfer_content,
      },
    ]);
    expect(await stock()).toBe(9);
    const live = await request(app.getHttpServer())
      .get(intentPath(order.code))
      .expect(200);
    expect(live.body).toEqual(payment);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8L8AAAAASUVORK5CYII=',
      'base64',
    );
    const provider = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: png })
      .mockRejectedValueOnce(new Error('test timeout'));
    try {
      const image = await request(app.getHttpServer())
        .get(qrPath(order.code))
        .expect(200)
        .expect('Content-Type', /image\/png/);
      expect(image.body).toEqual(png);
      const imageRequest = new URL(provider.mock.calls[0][0]);
      expect(imageRequest.searchParams.get('amount')).toBe(
        String(payment.amount_vnd),
      );
      expect(imageRequest.searchParams.get('addInfo')).toBe(
        payment.transfer_content,
      );
      await request(app.getHttpServer()).get(qrPath(order.code)).expect(502);
      expect(
        (await request(app.getHttpServer()).get(intentPath(order.code))).body
          .payment_status,
      ).toBe('PENDING');
      await request(app.getHttpServer())
        .post(`/api/admin/orders/${order.code}/confirm-payment`)
        .send({})
        .expect(401);
      await request(app.getHttpServer())
        .post('/api/payments/confirm')
        .set('Authorization', admin)
        .send({
          order_code: order.code,
          amount_vnd: 25000,
          transaction_id: randomUUID(),
        })
        .expect(201);
      expect(
        await db.payments.findMany({ where: { order_id: saved.id } }),
      ).toMatchObject([{ status: 'SUCCESS' }]);
      const paid = await request(app.getHttpServer())
        .get(intentPath(order.code))
        .expect(200);
      expect(paid.body.payment_status).toBe('SUCCESS');
      expect(paid.body.qr_image_url).toBeUndefined();
      await request(app.getHttpServer()).get(qrPath(order.code)).expect(400);
      expect(provider).toHaveBeenCalledTimes(2);
    } finally {
      provider.mockRestore();
    }
  });

  it('merges component stock requirements and returns authoritative price changes without creating an order', async () => {
    const combo = {
      combo_id: comboId,
      quantity: 2,
      price_version: 1,
      client_price_vnd: 44000,
    };
    const payload = checkout([combo]);
    await db.product_variants.update({
      where: { id: variantId },
      data: { price_vnd: 26000, price_version: 2 },
    });
    const changed = await post(payload).expect(409);
    expect(changed.body).toMatchObject({
      error_code: 'PRICE_CHANGED',
      details: { items: [{ combo_id: comboId, new_unit_price_vnd: 45000 }] },
    });
    expect(await stock()).toBe(10);
    await db.product_variants.update({
      where: { id: variantId },
      data: { stock: 3 },
    });
    const fresh = {
      ...payload,
      items: [{ ...combo, client_price_vnd: 45000 }],
    };
    const shortage = await post(fresh).expect(409);
    expect(shortage.body).toMatchObject({
      error_code: 'OUT_OF_STOCK',
      details: {
        items: [
          { variant_id: variantId, requested_qty: 4, available_stock: 3 },
        ],
      },
    });
    await db.product_variants.update({
      where: { id: variantId },
      data: { stock: 4 },
    });
    const created = await post(fresh).expect(201);
    expect(created.body.order).toMatchObject({
      grand_total_vnd: 90000,
      items: [{ combo_id: comboId, quantity: 2, title: 'Combo thử' }],
    });
    expect(await stock()).toBe(0);
  });

  it('creates one order for concurrent retries and rejects reusing the key with a changed cart', async () => {
    const body = checkout([{ ...item(), quantity: 10 }]);
    const [a, b] = await Promise.all([
      post(body).expect(201),
      post(body).expect(201),
    ]);
    expect(a.body.order.code).toBe(b.body.order.code);
    expect(await stock()).toBe(0);
    expect(
      await db.stock_movements.count({
        where: { reason: `Đơn ${a.body.order.code}` },
      }),
    ).toBe(1);
    const mismatch = await post({ ...body, items: [item()] }).expect(409);
    expect(mismatch.body.error_code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('keeps one order across code rotation and rejects a different seller using the same key', async () => {
    const body = checkout();
    const created = await post(body).expect(201);
    const rotate = (id: string, code: string) =>
      request(app.getHttpServer())
        .post(`/api/admin/sale-credentials/${id}/rotate`)
        .set('Authorization', admin)
        .send({ seller_code: code });
    const replacement = newCode();
    await rotate(memberId, replacement).expect(201);
    await post(body).expect(403);
    const replay = await post({ ...body, seller_code: replacement }).expect(
      201,
    );
    expect(replay.body.order.code).toBe(created.body.order.code);
    await rotate(memberId, sellerCode).expect(409);
    sellerCode = replacement;
    const otherUser = await db.users.create({
      data: {
        full_name: 'TNV khác',
        email: `${randomUUID()}@example.test`,
        password_hash: 'unused',
      },
    });
    const other = await db.team_members.create({
      data: { team_id: teamId, user_id: otherUser.id, role: 'MEMBER' },
    });
    const otherCode = newCode();
    await rotate(other.id, otherCode).expect(201);
    const mismatch = await post({ ...body, seller_code: otherCode }).expect(
      409,
    );
    expect(mismatch.body.error_code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await stock()).toBe(9);
  });

  it('lets only one distinct request buy the last unit', async () => {
    await db.product_variants.update({
      where: { id: variantId },
      data: { stock: 1 },
    });
    const outcomes = await Promise.all([post(checkout()), post(checkout())]);
    expect(outcomes.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(
      outcomes.find((result) => result.status === 409)?.body.error_code,
    ).toBe('OUT_OF_STOCK');
    expect(await stock()).toBe(0);
  });

  it('rolls stock and order back when the payment insert fails', async () => {
    // Test database only. Fail a late write after stock has already been decremented.
    await db.$executeRaw`ALTER TABLE payments ADD CONSTRAINT public_sales_test_fail_payment CHECK (amount_vnd <> 25000) NOT VALID`;
    const body = checkout();
    const before = await db.orders.count();
    const movements = await db.stock_movements.count();
    try {
      await post(body).expect(500);
      expect(await stock()).toBe(10);
      expect(await db.orders.count()).toBe(before);
      expect(await db.stock_movements.count()).toBe(movements);
      expect(
        await db.idempotency_keys.count({ where: { key: body.idem_key } }),
      ).toBe(0);
    } finally {
      await db.$executeRaw`ALTER TABLE payments DROP CONSTRAINT public_sales_test_fail_payment`;
    }
    await post(body).expect(201);
  });

  it('validates input, refuses wrong or revoked codes and rate limits attempts', async () => {
    const body = checkout();
    await post({ ...body, seller_code: 'ABCD' }).expect(400);
    await post({ ...body, customer_name: '  ' }).expect(400);
    await post({ ...body, items: [{ quantity: 1, price_version: 1 }] }).expect(
      400,
    );
    await post({ ...body, items: [{ ...item(), combo_id: comboId }] }).expect(
      400,
    );
    await post({ ...body, items: [{ ...item(), quantity: true }] }).expect(400);
    const wrong = await post({ ...body, seller_code: '00000' }).expect(403);
    expect(wrong.body.error_code).toBe('SALE_CODE_INVALID');
    await request(app.getHttpServer())
      .delete(`/api/admin/sale-credentials/${memberId}`)
      .set('Authorization', admin)
      .expect(200);
    const revoked = await post(body).expect(403);
    expect(revoked.body.error_code).toBe('SALE_CODE_INVALID');
    const listed = await request(app.getHttpServer())
      .get('/api/admin/sale-credentials')
      .set('Authorization', admin)
      .expect(200);
    const credential = listed.body.data.find(
      (entry: { member_id: string }) => entry.member_id === memberId,
    );
    expect(credential).toMatchObject({ status: 'REVOKED' });
    expect(credential).not.toHaveProperty('code');
    await db.$executeRaw`UPDATE sale_code_attempts SET attempts = 20, window_start = CURRENT_TIMESTAMP`;
    await post(body).expect(429).expect('Retry-After', '60');
    expect(await stock()).toBe(10);
  });
});

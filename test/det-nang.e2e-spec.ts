import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { hash } from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { buildVietQrPayload } from '../src/orders/helpers/vietqr.helper';
import { PrismaService } from '../src/prisma/prisma.service';

const run =
  process.env.RUN_DB_INTEGRATION === 'true' ? describe : describe.skip;

run('Dệt Nắng HTTP contract on PostgreSQL', () => {
  const suffix = randomUUID().slice(0, 8);
  const password = 'LocalTestOnly123!';
  let app: INestApplication;
  let db: PrismaService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const database = new URL(process.env.DATABASE_URL!);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname) ||
      !database.pathname.endsWith('_test')
    )
      throw new Error('Use a loopback PostgreSQL database named *_test.');
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app
      .getHttpAdapter()
      .getInstance()
      .set('json replacer', (_key: string, value: unknown) =>
        typeof value === 'bigint' ? Number(value) : value,
      );
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
  });

  afterAll(async () => {
    await app?.close();
  });
  afterEach(() => jest.restoreAllMocks());

  async function account(label: string, role: 'ADMIN' | 'STAFF') {
    const email = `${label}-${suffix}@test.invalid`;
    const user = await db.users.create({
      data: {
        email,
        password_hash: await hash(password, 4),
        role,
        full_name: label,
      },
    });
    const login = await http()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return { user, bearer: `Bearer ${login.body.access_token}` };
  }

  it('covers issue, checkout replay, QR retry, rotation and pickup', async () => {
    const [admin, seller, handler, outsider] = await Promise.all([
      account('admin', 'ADMIN'),
      account('seller', 'STAFF'),
      account('handler', 'STAFF'),
      account('outsider', 'STAFF'),
    ]);
    const team = await db.teams.create({
      data: { name: 'Đội thử nghiệm', code: suffix },
    });
    const otherTeam = await db.teams.create({
      data: { name: 'Đội khác', code: `other-${suffix}` },
    });
    const member = await db.team_members.create({
      data: { team_id: team.id, user_id: seller.user.id, role: 'STAFF' },
    });
    await db.team_members.createMany({
      data: [
        { team_id: team.id, user_id: handler.user.id, role: 'STAFF' },
        { team_id: otherTeam.id, user_id: outsider.user.id, role: 'STAFF' },
      ],
    });
    const image = 'http://localhost/test-product.png';
    const product = await db.products.create({
      data: { name: `Catalog ${suffix}`, image_url: image },
    });
    const variant = await db.product_variants.create({
      data: {
        product_id: product.id,
        sku: 'TEST',
        option1: 'Đỏ',
        price_vnd: 20_000,
        price_version: 17n,
        stock: 10,
      },
    });
    const combo = await db.combos.create({
      data: {
        name: `Combo ${suffix}`,
        slug: suffix,
        cover_image_url: image,
        price_version: 18n,
        pricing_type: 'SUM_COMPONENTS',
        components: {
          create: [
            {
              variant_id: variant.id,
              quantity: 1,
              unit_price_override_vnd: 5_000,
            },
            { variant_id: variant.id, quantity: 2 },
          ],
        },
      },
    });
    const catalog = await http().get('/api/products').expect(200);
    expect(
      catalog.body.find((entry: { id: string }) => entry.id === product.id),
    ).toMatchObject({
      image_url: image,
      variants: [
        expect.objectContaining({
          option1: 'Đỏ',
          stock: 10,
          price_version: 17,
        }),
      ],
    });
    const combos = await http().get('/api/combos').expect(200);
    expect(
      combos.body.find((entry: { id: string }) => entry.id === combo.id),
    ).toMatchObject({
      stock: 3,
      computed_price_vnd: 45_000,
      image_url: image,
    });
    for (const path of ['/api/admin/products', '/api/admin/combos']) {
      await http().get(path).expect(401);
      await http().get(path).set('Authorization', seller.bearer).expect(403);
      await http().get(path).set('Authorization', admin.bearer).expect(200);
    }

    const credentials = '/api/admin/sale-credentials';
    const rotate = `${credentials}/${member.id}/rotate`;
    await http().post(rotate).expect(401);
    await http().post(rotate).set('Authorization', seller.bearer).expect(403);
    const issue = () =>
      http()
        .post(rotate)
        .set('Authorization', admin.bearer)
        .expect('Cache-Control', 'no-store')
        .expect(201);
    const { body: issued } = await issue();
    expect(issued).toEqual({
      member_id: member.id,
      status: 'ACTIVE',
      code: expect.stringMatching(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/),
    });
    const { body: list } = await http()
      .get(credentials)
      .set('Authorization', admin.bearer)
      .expect(200);
    expect(
      list.data.find(
        (entry: { member_id: string }) => entry.member_id === member.id,
      ),
    ).not.toHaveProperty('code');

    const buy = (body: object) =>
      http().post('/api/public/sales/checkout').send(body);
    const checkout = {
      customer_name: 'Nguyễn Văn An',
      seller_code: issued.code,
      idem_key: randomUUID(),
      items: [
        {
          variant_id: variant.id,
          quantity: 1,
          price_version: 17,
          client_price_vnd: 20_000,
        },
        {
          combo_id: combo.id,
          quantity: 2,
          price_version: 18,
          client_price_vnd: 45_000,
        },
      ],
    };
    const stale = await buy({
      ...checkout,
      items: [{ ...checkout.items[0], client_price_vnd: 19_000 }],
    }).expect(409);
    expect(stale.body.error_code).toBe('PRICE_CHANGED');
    const invalid = await buy({ ...checkout, seller_code: '00000' }).expect(403);
    expect(invalid.body.error_code).toBe('SALE_CODE_INVALID');
    const soldOut = await buy({
      ...checkout,
      items: [{ ...checkout.items[0], quantity: 11 }],
    }).expect(409);
    expect(soldOut.body.error_code).toBe('OUT_OF_STOCK');
    const [{ body: sale }, { body: replay }] = await Promise.all([
      buy(checkout).expect(201),
      buy(checkout).expect(201),
    ]);
    expect(replay).toEqual(sale);
    const otherCart = await buy({
      ...checkout,
      items: [{ ...checkout.items[0], quantity: 2 }],
    }).expect(409);
    expect(otherCart.body.error_code).toBe('IDEMPOTENCY_KEY_REUSED');
    const code = sale.order.code as string;
    const memo = `VanAn gayquyxtn27 ${code}`;
    expect(sale.payment).toMatchObject({
      order_code: code,
      amount_vnd: 110_000,
      transfer_content: memo,
      payment_status: 'PENDING',
      order_status: 'CREATED',
    });
    expect(sale.seller).toEqual({ name: 'seller', team_name: team.name });
    expect(sale.order).toMatchObject({
      created_by_user_id: seller.user.id,
      team: { id: team.id },
    });
    expect(
      await db.product_variants.findUnique({ where: { id: variant.id } }),
    ).toMatchObject({ stock: 3 });
    expect(
      await db.orders.count({ where: { seller_user_id: seller.user.id } }),
    ).toBe(1);

    const upstream = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('Test outage'))
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        expect(url.hostname).toBe('img.vietqr.io');
        expect(url.searchParams.get('amount')).toBe('110000');
        expect(url.searchParams.get('addInfo')).toBe(memo);
        const payload = buildVietQrPayload({
          bankBin: '970436',
          accountNo: '0000000000',
          amount: 110_000,
          transferContent: memo,
        });
        const svg = await QRCode.toString(payload, { type: 'svg' });
        return new Response(svg, {
          headers: { 'content-type': 'image/svg+xml' },
        });
      });
    const qr = await http().get(sale.payment.qr_download_url).expect(503);
    expect(qr.body.error_code).toBe('VIETQR_UNAVAILABLE');
    await http()
      .get(sale.payment.qr_download_url)
      .expect('Content-Type', /image\/png/)
      .expect(200);
    expect(upstream).toHaveBeenCalledTimes(2);
    const intent = `/api/orders/${code}/payment-intent`;
    expect((await http().get(intent).expect(200)).body).toEqual(sale.payment);

    const { body: replacement } = await issue();
    expect(replacement.code).not.toBe(issued.code);
    expect((await buy(checkout).expect(403)).body.error_code).toBe(
      'SALE_CODE_INVALID',
    );
    expect(
      (await buy({ ...checkout, seller_code: replacement.code }).expect(201))
        .body,
    ).toEqual(sale);
    await http()
      .delete(`${credentials}/${member.id}`)
      .set('Authorization', admin.bearer)
      .expect(200);
    expect(
      (await buy({ ...checkout, seller_code: replacement.code }).expect(403))
        .body.error_code,
    ).toBe('SALE_CODE_INVALID');
    await http().get(intent).expect(200);

    await http()
      .post(`/api/admin/orders/${code}/confirm-payment`)
      .set('Authorization', admin.bearer)
      .send({ amountVnd: 110_000, transactionId: `TEST-${suffix}` })
      .expect(201);
    const teamOrder = `/api/team/orders/${code}`;
    await http()
      .get(teamOrder)
      .set('Authorization', outsider.bearer)
      .expect(403);
    await http().get(teamOrder).set('Authorization', seller.bearer).expect(200);
    await http()
      .post(`${teamOrder}/assign`)
      .set('Authorization', seller.bearer)
      .send({ assigneeUserId: handler.user.id })
      .expect(201);
    await http()
      .post(`${teamOrder}/mark-delivered`)
      .set('Authorization', seller.bearer)
      .expect(403);
    const queue = await http()
      .get('/api/team/my-shipments')
      .set('Authorization', handler.bearer)
      .expect(200);
    expect(JSON.stringify(queue.body)).toContain(code);
    await http()
      .post(`${teamOrder}/start-delivery`)
      .set('Authorization', handler.bearer)
      .send({})
      .expect(201);
    await http()
      .post(`${teamOrder}/mark-delivered`)
      .set('Authorization', handler.bearer)
      .expect(201);
    expect((await http().get(intent).expect(200)).body).toMatchObject({
      payment_status: 'SUCCESS',
      order_status: 'FULFILLED',
    });

    const eveningUtc = new Date('2050-02-03T18:00:00.000Z');
    await db.orders.update({ where: { code }, data: { created_at: eveningUtc } });
    const daily = await http()
      .get('/api/admin/statistics/daily')
      .set('Authorization', admin.bearer)
      .query({ from: eveningUtc.toISOString(), to: eveningUtc.toISOString() })
      .expect(200);
    expect(daily.body).toEqual([
      expect.objectContaining({ date: '2050-02-04T00:00:00.000Z' }),
    ]);
  });

  it('keeps student donation date filters and campaign reconciliation independent', async () => {
    const [admin, staff] = await Promise.all([
      account('finance', 'ADMIN'),
      account('finance-staff', 'STAFF'),
    ]);
    const student = await db.donations.create({
      data: {
        donation_code: suffix,
        mssv: suffix,
        student_name: 'Học sinh thử nghiệm',
        amount: 40_000,
        payment_provider: 'VIETQR',
        created_at: new Date('2026-12-03T23:30:00+07:00'),
      },
    });
    const oldEndpoint = '/api/admin/donations';
    await http().get(oldEndpoint).expect(401);
    await http()
      .post(`${oldEndpoint}/${student.id}/confirm`)
      .set('Authorization', staff.bearer)
      .expect(403);
    const list = await http()
      .get(oldEndpoint)
      .set('Authorization', admin.bearer)
      .query({
        mssv: suffix,
        page: 1,
        limit: 1,
        status: 'PENDING',
        startDate: '2026-12-03',
        endDate: '2026-12-03',
      })
      .expect(200);
    expect(list.body.meta).toEqual({ total: 1, page: 1, limit: 1, pages: 1 });
    expect(list.body.data[0].id).toBe(student.id);
    await http()
      .get(oldEndpoint)
      .set('Authorization', admin.bearer)
      .query({ page: 0 })
      .expect(400);
    const confirmed = await http()
      .post(`${oldEndpoint}/${student.id}/confirm`)
      .set('Authorization', admin.bearer)
      .expect(201);
    expect(confirmed.body).toMatchObject({
      payment_status: 'CONFIRMED',
      pvcd_points: 7,
    });

    const created = await http()
      .post('/api/campaigns/2027/donations')
      .set('Idempotency-Key', randomUUID())
      .send({ donorType: 'guest', fullName: `Guest ${suffix}`, amount: 45_000 })
      .expect(201);
    const { id, transferCode } = created.body;
    const endpoint = '/api/admin/campaigns/2027/donations';
    await http().get(endpoint).set('Authorization', staff.bearer).expect(403);
    const verify = (amount: number) =>
      http()
        .post(`${endpoint}/${id}/confirm`)
        .set('Authorization', admin.bearer)
        .send({
          amount,
          transferCode,
          bankTransactionRef: `CAMPAIGN-${suffix}`,
        });
    await verify(44_000).expect(409);
    await verify(45_000).expect(200);
    const campaign = await http()
      .get(endpoint)
      .set('Authorization', admin.bearer)
      .query({ search: transferCode, status: 'CONFIRMED', page: 1, limit: 1 })
      .expect(200);
    expect(campaign.body.data).toEqual([
      expect.objectContaining({
        id,
        status: 'CONFIRMED',
        amount: 45_000,
        bankTransactionRef: `CAMPAIGN-${suffix.toUpperCase()}`,
      }),
    ]);
  });
});

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PrismaService } from '../prisma/prisma.service';
import { AdminProductsController } from './products/admin-products.controller';
import { AdminProductsService } from './products/admin-products.service';
import { AdminCombosController } from './combos/admin-combos.controller';
import { AdminCombosService } from './combos/admin-combos.service';

const subject = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';
const variantId = '33333333-3333-4333-8333-333333333333';
const comboId = '44444444-4444-4444-8444-444444444444';
const TEST_JWT_SECRET = 'catalog-authorization-synthetic-test-secret';

function authorization(
  role: string,
  secret = TEST_JWT_SECRET,
  expired = false,
) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const payload = Buffer.from(
    JSON.stringify({
      sub: subject,
      role,
      exp: Math.floor(Date.now() / 1000) + (expired ? -60 : 300),
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `Bearer ${header}.${payload}.${signature}`;
}

type CatalogRoute = {
  name: string;
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  target: 'products' | 'combos';
  handler: string;
  body?: Record<string, unknown>;
  upload?: boolean;
};

const priceUpdate: CatalogRoute = {
  name: 'PATCH product variant price and stock',
  method: 'patch',
  path: `/api/admin/products/${productId}/variants/${variantId}`,
  target: 'products',
  handler: 'updateVariant',
  body: { priceVnd: 35000, stock: 8 },
};
const componentUpdate: CatalogRoute = {
  name: 'PATCH combo price and component configuration',
  method: 'patch',
  path: `/api/admin/combos/${comboId}`,
  target: 'combos',
  handler: 'update',
  body: {
    listPriceVnd: 50000,
    components: [{ variantId, quantity: 2, unitPriceOverrideVnd: 20000 }],
  },
};
const routes: CatalogRoute[] = [
  {
    name: 'GET product list',
    method: 'get',
    path: '/api/admin/products',
    target: 'products',
    handler: 'list',
  },
  {
    name: 'GET product detail',
    method: 'get',
    path: `/api/admin/products/${productId}`,
    target: 'products',
    handler: 'getById',
  },
  {
    name: 'POST product',
    method: 'post',
    path: '/api/admin/products',
    target: 'products',
    handler: 'create',
    body: {
      name: 'Sản phẩm mẫu',
      variants: [{ sku: 'TEST-1', priceVnd: 25000, stock: 5 }],
    },
  },
  {
    name: 'PATCH product metadata',
    method: 'patch',
    path: `/api/admin/products/${productId}`,
    target: 'products',
    handler: 'update',
    body: { name: 'Tên cập nhật' },
  },
  {
    name: 'DELETE product',
    method: 'delete',
    path: `/api/admin/products/${productId}`,
    target: 'products',
    handler: 'delete',
  },
  {
    name: 'POST product variant',
    method: 'post',
    path: `/api/admin/products/${productId}/variants`,
    target: 'products',
    handler: 'createVariant',
    body: { sku: 'TEST-2', priceVnd: 30000, stock: 3 },
  },
  priceUpdate,
  {
    name: 'DELETE product variant',
    method: 'delete',
    path: `/api/admin/products/${productId}/variants/${variantId}`,
    target: 'products',
    handler: 'deleteVariant',
  },
  {
    name: 'PATCH product image',
    method: 'patch',
    path: `/api/admin/products/${productId}/image`,
    target: 'products',
    handler: 'uploadImage',
    upload: true,
  },
  {
    name: 'GET combo list',
    method: 'get',
    path: '/api/admin/combos',
    target: 'combos',
    handler: 'list',
  },
  {
    name: 'GET combo detail',
    method: 'get',
    path: `/api/admin/combos/${comboId}`,
    target: 'combos',
    handler: 'getById',
  },
  {
    name: 'POST combo',
    method: 'post',
    path: '/api/admin/combos',
    target: 'combos',
    handler: 'create',
    body: {
      name: 'Combo mẫu',
      slug: 'combo-test',
      pricingType: 'FIXED_PRICE',
      listPriceVnd: 45000,
      components: [{ variantId, quantity: 1 }],
    },
  },
  componentUpdate,
  {
    name: 'DELETE combo',
    method: 'delete',
    path: `/api/admin/combos/${comboId}`,
    target: 'combos',
    handler: 'delete',
  },
  {
    name: 'PATCH combo image',
    method: 'patch',
    path: `/api/admin/combos/${comboId}/image`,
    target: 'combos',
    handler: 'uploadImage',
    upload: true,
  },
];

describe('Admin catalog HTTP authorization boundary', () => {
  let app: INestApplication;
  let previousSecret: string | undefined;
  const prisma = { users: { findUnique: jest.fn() } };
  const services: Record<CatalogRoute['target'], Record<string, jest.Mock>> = {
    products: Object.fromEntries(
      [
        'list',
        'getById',
        'create',
        'update',
        'delete',
        'createVariant',
        'updateVariant',
        'deleteVariant',
        'uploadImage',
      ].map((name) => [name, jest.fn()]),
    ),
    combos: Object.fromEntries(
      ['list', 'getById', 'create', 'update', 'delete', 'uploadImage'].map(
        (name) => [name, jest.fn()],
      ),
    ),
  };
  const currentAccount = (role: string) => ({
    id: subject,
    full_name: 'Tài khoản kiểm thử',
    email: 'catalog@example.test',
    phone: null,
    role,
  });
  function call(route: CatalogRoute, bearer?: string) {
    const pending = request(app.getHttpServer())[route.method](route.path);
    if (bearer) pending.set('Authorization', bearer);
    if (route.upload)
      pending.attach('file', Buffer.from('synthetic-catalog-image'), {
        filename: 'fixture.png',
        contentType: 'image/png',
      });
    else if (route.body) pending.send(route.body);
    return pending;
  }
  function expectNoCatalogAccess() {
    for (const target of Object.values(services)) {
      for (const method of Object.values(target))
        expect(method).not.toHaveBeenCalled();
    }
  }

  beforeAll(async () => {
    previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    const module = await Test.createTestingModule({
      controllers: [AdminProductsController, AdminCombosController],
      providers: [
        { provide: AdminProductsService, useValue: services.products },
        { provide: AdminCombosService, useValue: services.combos },
        { provide: PrismaService, useValue: prisma },
        JwtAuthGuard,
        RolesGuard,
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
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  beforeEach(() => {
    prisma.users.findUnique
      .mockReset()
      .mockResolvedValue(currentAccount('STAFF'));
    for (const target of Object.values(services)) {
      for (const method of Object.values(target))
        method.mockReset().mockResolvedValue({ ok: true });
    }
  });

  describe.each(routes)('$name', (route) => {
    it('rejects anonymous access before reaching catalog services', async () => {
      await call(route).expect(401);
      expect(prisma.users.findUnique).not.toHaveBeenCalled();
      expectNoCatalogAccess();
    });
    it('rejects an authenticated STAFF account before reaching catalog services', async () => {
      await call(route, authorization('STAFF')).expect(403);
      expect(prisma.users.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: subject } }),
      );
      expectNoCatalogAccess();
    });
    it('allows an authenticated ADMIN account through to the correct service', async () => {
      prisma.users.findUnique.mockResolvedValue(currentAccount('ADMIN'));
      const response = await call(route, authorization('ADMIN')).expect(
        route.method === 'post' ? 201 : 200,
      );
      expect(response.body).toEqual({ ok: true });
      const handler = services[route.target][route.handler];
      expect(handler).toHaveBeenCalledTimes(1);
      if (route.body)
        expect(handler.mock.calls[0].at(-1)).toMatchObject(route.body);
    });
  });

  describe.each([priceUpdate, componentUpdate])(
    '$name privilege rechecks',
    (route) => {
      it('rejects stale ADMIN claims when the current DB account is STAFF', async () => {
        await call(route, authorization('ADMIN')).expect(403);
        expectNoCatalogAccess();
      });
      it('rejects a deleted account even if the token still has ADMIN claims', async () => {
        prisma.users.findUnique.mockResolvedValue(null);
        await call(route, authorization('ADMIN')).expect(401);
        expectNoCatalogAccess();
      });
      it('rejects an invalid signature before looking up the account', async () => {
        await call(
          route,
          authorization('ADMIN', 'wrong-synthetic-test-secret'),
        ).expect(401);
        expect(prisma.users.findUnique).not.toHaveBeenCalled();
        expectNoCatalogAccess();
      });
      it('rejects an expired token before looking up the account', async () => {
        await call(route, authorization('ADMIN', TEST_JWT_SECRET, true)).expect(
          401,
        );
        expect(prisma.users.findUnique).not.toHaveBeenCalled();
        expectNoCatalogAccess();
      });
    },
  );
});

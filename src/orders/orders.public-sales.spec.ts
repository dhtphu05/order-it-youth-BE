import { ConfigService } from '@nestjs/config';
import { OrdersService } from './orders.service';
import { payment_method, Prisma } from '@prisma/client';
import * as orderCodes from './helpers/order-code.helper';
import * as qrHelpers from './helpers/vietqr.helper';
import {
  buildPublicSaleMemo,
  normalizeCustomerName,
} from './helpers/public-sale.helper';

describe('public-sale payment details', () => {
  it('keeps the customer name readable and uses the exact agreed transfer memo', () => {
    expect(normalizeCustomerName('  Nguyễn   Văn Đạt  ')).toBe(
      'Nguyễn Văn Đạt',
    );
    expect(buildPublicSaleMemo('  Nguyễn   Văn Đạt  ', 'ABC234')).toBe(
      'VanDat gayquyxtn27 ABC234',
    );
  });

  it('rejects a name that cannot produce a meaningful bank reference', () => {
    expect(() => buildPublicSaleMemo(' !!! ', 'ABC234')).toThrow();
  });

  it('rebuilds QR from persisted amount and reference without creating an order', async () => {
    const render = jest
      .spyOn(qrHelpers, 'generateVietQrPng')
      .mockResolvedValueOnce(Buffer.from('89504e470d0a1a0a', 'hex'));
    const prisma = {
      orders: {
        findUnique: jest.fn().mockResolvedValue({
          code: 'XTN27-ABC123',
          payment_status: 'PENDING',
          order_status: 'CREATED',
          grand_total_vnd: 40000,
          payment_reference: 'NguyenVanDat_GayquyXTN2027_XTN27-ABC123',
        }),
      },
    };
    const config = new ConfigService({
      PAYMENT_BANK_CODE: '970422',
      PAYMENT_ACCOUNT_NO: '123456789',
      PAYMENT_ACCOUNT_NAME: 'QUY XTN',
    });
    const service = new OrdersService(prisma as any, config);
    const payment = await service.getPaymentIntent('XTN27-ABC123');
    expect(payment.amount_vnd).toBe(40000);
    expect(payment.transfer_content).toBe(
      'NguyenVanDat_GayquyXTN2027_XTN27-ABC123',
    );
    expect(payment.qr_image_url).toBe(
      '/api/orders/XTN27-ABC123/payment-qr.png',
    );
    expect(payment.qr_download_url).toBe(
      '/api/orders/XTN27-ABC123/payment-qr.png',
    );
    const png = await service.getPaymentQr('XTN27-ABC123');
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(render).toHaveBeenCalledWith({
      bankBin: '970422',
      accountNo: '123456789',
      amount: 40000,
      transferContent: 'NguyenVanDat_GayquyXTN2027_XTN27-ABC123',
    });
    expect(prisma.orders.findUnique).toHaveBeenCalledTimes(2);
    render.mockRestore();
  });

  it.each(['PENDING', 'SUCCESS'])(
    'keeps cash QR readable after delivery with %s payment without writes',
    async (status) => {
      const render = jest
        .spyOn(qrHelpers, 'generateVietQrPng')
        .mockResolvedValue(Buffer.from('cash PNG'));
      const prisma = {
        orders: {
          findUnique: jest.fn().mockResolvedValue({
            code: 'ABC234',
            payment_method: 'CASH',
            payment_status: status,
            order_status: 'FULFILLED',
            fulfillment_type: 'DELIVERY',
            grand_total_vnd: 45000,
            payment_reference: 'stored-cash-memo',
          }),
          create: jest.fn(),
          update: jest.fn(),
        },
        payments: { create: jest.fn() },
        product_variants: { updateMany: jest.fn() },
        $transaction: jest.fn(),
      };
      const service = new OrdersService(
        prisma as any,
        new ConfigService({
          PAYMENT_BANK_CODE: '970422',
          PAYMENT_ACCOUNT_NO: '123456789',
          PAYMENT_ACCOUNT_NAME: 'QUY XTN',
        }),
      );
      expect(await service.getPaymentIntent('ABC234')).toMatchObject({
        payment_method: 'CASH',
        payment_status: status,
        order_status: 'FULFILLED',
        amount_vnd: 45000,
        transfer_content: 'stored-cash-memo',
        qr_image_url: '/api/orders/ABC234/payment-qr.png',
        qr_download_url: '/api/orders/ABC234/payment-qr.png',
      });
      await expect(service.getPaymentQr('ABC234')).resolves.toEqual(
        Buffer.from('cash PNG'),
      );
      expect(render).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 45000,
          transferContent: 'stored-cash-memo',
        }),
      );
      expect(prisma.orders.create).not.toHaveBeenCalled();
      expect(prisma.orders.update).not.toHaveBeenCalled();
      expect(prisma.payments.create).not.toHaveBeenCalled();
      expect(prisma.product_variants.updateMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      render.mockRestore();
    },
  );

  it('does not offer a QR for a refunded cash order', async () => {
    const prisma = {
      orders: {
        findUnique: jest.fn().mockResolvedValue({
          code: 'ABC234',
          payment_method: 'CASH',
          payment_status: 'REFUNDED',
          order_status: 'FULFILLED',
        }),
      },
    };
    const service = new OrdersService(prisma as any, new ConfigService());
    await expect(service.getPaymentIntent('ABC234')).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({ error_code: 'ORDER_NOT_PAYABLE' }),
    });
    await expect(service.getPaymentQr('ABC234')).rejects.toMatchObject({
      status: 400,
    });
  });

  it('does not offer a QR for a cancelled order', async () => {
    const prisma = {
      orders: {
        findUnique: jest.fn().mockResolvedValue({
          code: 'XTN27-ABC123',
          payment_status: 'PENDING',
          order_status: 'CANCELLED',
        }),
      },
    };
    await expect(
      new OrdersService(prisma as any, new ConfigService()).getPaymentIntent(
        'XTN27-ABC123',
      ),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe('public-sale trusted checkout', () => {
  const config = new ConfigService({
    PAYMENT_BANK_CODE: '970422',
    PAYMENT_ACCOUNT_NO: '123456789',
    PAYMENT_ACCOUNT_NAME: 'QUY XTN',
  });
  const context = {
    credentialId: 'credential-id',
    credentialDigest: 'digest',
    memberId: 'member-id',
    sellerUserId: 'seller-id',
    sellerName: 'TNV A',
    teamId: 'team-id',
    teamName: 'Đội A',
    requestHash: 'hash-1',
  };
  const dto = {
    full_name: 'Nguyễn Văn An',
    idem_scope: 'public-sale',
    idem_key: 'key',
    items: [{ variant_id: 'variant-id', quantity: 2, price_version: 1 }],
  };

  it('rejects untrusted use of the reserved scope before touching storage', async () => {
    const prisma = { idempotency_keys: { findFirst: jest.fn() } };
    await expect(
      new OrdersService(prisma as any, config).checkout(dto),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.idempotency_keys.findFirst).not.toHaveBeenCalled();
  });

  it('rejects a changed payload on replay before checking or deducting stock', async () => {
    const prisma = {
      idempotency_keys: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ request_hash: 'other', order_code: 'existing' }),
      },
      product_variants: { findMany: jest.fn() },
    };
    await expect(
      new OrdersService(prisma as any, config).checkout(dto, context),
    ).rejects.toMatchObject({ status: 409 });
    expect(prisma.product_variants.findMany).not.toHaveBeenCalled();
  });

  it('checks QR configuration before reserving stock or an order', async () => {
    const prisma = { idempotency_keys: { findFirst: jest.fn() } };
    const invalid = new ConfigService({
      PAYMENT_BANK_CODE: 'MB',
      PAYMENT_ACCOUNT_NO: '123',
      PAYMENT_ACCOUNT_NAME: 'QUY',
    });
    await expect(
      new OrdersService(prisma as any, invalid).checkout(dto, context),
    ).rejects.toMatchObject({ status: 503 });
    expect(prisma.idempotency_keys.findFirst).not.toHaveBeenCalled();
  });

  it('reserves idempotency before stock, keeps trusted attribution and creates the exact memo', async () => {
    const events: string[] = [];
    const tx = {
      idempotency_keys: {
        create: jest.fn(async () => {
          events.push('key');
        }),
        update: jest.fn(),
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { id: 'seller-id', full_name: 'TNV A', phone: null, role: 'STAFF' },
        ]),
      product_variants: {
        updateMany: jest.fn(async () => {
          events.push('stock');
          return { count: 1 };
        }),
      },
      orders: {
        create: jest.fn(async ({ data }) => ({
          ...data,
          items: data.items.create,
          team: { id: 'team-id', code: 'TEAM', name: 'Đội A' },
          delivery_attempts: 0,
        })),
      },
    };
    const prisma = {
      idempotency_keys: { findFirst: jest.fn().mockResolvedValue(null) },
      product_variants: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'variant-id',
            price_version: 1n,
            price_vnd: 20000,
            stock: 10,
            product: { name: 'Móc khóa' },
          },
        ]),
      },
      $transaction: jest.fn(async (work) => work(tx)),
      $queryRaw: jest.fn(),
    };
    const result = await new OrdersService(prisma as any, config).checkout(
      dto,
      context,
    );
    expect(events).toEqual(['key', 'stock']);
    expect(result.grand_total_vnd).toBe(40000);
    expect(result.code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
    expect(tx.orders.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          team_id: 'team-id',
          seller_user_id: 'seller-id',
          created_by_user_id: 'seller-id',
          shipment: {
            create: expect.objectContaining({
              assigned_user_id: 'seller-id',
              status: 'ASSIGNED',
            }),
          },
          seller_name_snapshot: 'TNV A',
          seller_team_name_snapshot: 'Đội A',
          team_assignment_source: 'MANUAL',
          payment_reference: `VanAn gayquyxtn27 ${result.code}`,
          payment_method: 'VIETQR',
          fulfillment_type: 'DELIVERY',
          address: null,
        }),
      }),
    );
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('rejects a stale displayed combo price even when its version did not change', async () => {
    const prisma = {
      idempotency_keys: { findFirst: jest.fn().mockResolvedValue(null) },
      combos: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'combo-id',
            name: 'Combo mới',
            is_active: true,
            pricing_type: 'SUM_COMPONENTS',
            list_price_vnd: 1,
            amount_off_vnd: 0,
            percent_off: 0,
            price_version: 7n,
            components: [
              {
                variant_id: 'variant-id',
                quantity: 2,
                unit_price_override_vnd: null,
                variant: {
                  id: 'variant-id',
                  sku: 'NEW',
                  price_vnd: 30000,
                  price_version: 9n,
                  stock: 10,
                  product: { name: 'Món' },
                },
              },
            ],
          },
        ]),
      },
      $transaction: jest.fn(),
    };
    const request = {
      ...dto,
      items: [
        {
          combo_id: 'combo-id',
          quantity: 1,
          price_version: 7,
          client_price_vnd: 40000,
        },
      ],
    };
    await expect(
      new OrdersService(prisma as any, config).checkout(request, context),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        error_code: 'PRICE_CHANGED',
        details: {
          items: [
            {
              combo_id: 'combo-id',
              old_unit_price_vnd: 40000,
              new_unit_price_vnd: 60000,
            },
          ],
        },
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('short public order code collisions', () => {
  const config = new ConfigService({
    PAYMENT_BANK_CODE: '970422',
    PAYMENT_ACCOUNT_NO: '123456789',
    PAYMENT_ACCOUNT_NAME: 'QUY XTN',
  });
  const context = {
    credentialId: 'credential-id',
    credentialDigest: 'digest',
    memberId: 'member-id',
    sellerUserId: 'seller-id',
    sellerName: 'TNV A',
    teamId: 'team-id',
    teamName: 'Đội A',
    requestHash: 'hash-1',
  };
  const dto = {
    full_name: 'Nguyễn Văn An',
    idem_scope: 'public-sale',
    idem_key: 'collision-key',
    items: [{ variant_id: 'variant-id', quantity: 2, price_version: 1 }],
  };
  const uniqueError = (target: string[]) =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target },
    });

  function storage() {
    let state: { stock: number; key: any; orders: any[] } = {
      stock: 10,
      key: null,
      orders: [],
    };
    const tx = {
      idempotency_keys: {
        create: jest.fn(async ({ data }) => {
          state = { ...state, key: data };
        }),
        update: jest.fn(async ({ data }) => {
          state = { ...state, key: { ...state.key, ...data } };
        }),
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { id: 'seller-id', full_name: 'TNV A', phone: null, role: 'STAFF' },
        ]),
      product_variants: {
        updateMany: jest.fn(async ({ data }) => {
          state = { ...state, stock: state.stock - data.stock.decrement };
          return { count: 1 };
        }),
      },
      orders: {
        create: jest.fn(async ({ data }) => {
          if (data.code === 'ABCD23') throw uniqueError(['code']);
          const order = {
            ...data,
            items: data.items.create,
            delivery_attempts: 0,
          };
          state = { ...state, orders: [...state.orders, order] };
          return order;
        }),
      },
    };
    const prisma = {
      idempotency_keys: { findFirst: jest.fn(async () => state.key) },
      product_variants: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'variant-id',
            price_version: 1n,
            price_vnd: 20000,
            stock: 10,
            product: { name: 'Móc khóa' },
          },
        ]),
      },
      orders: {
        findFirst: jest.fn(async ({ where }) =>
          state.orders.find((order) => order.code === where.code),
        ),
      },
      $transaction: jest.fn(async (work) => {
        const before = state;
        try {
          return await work(tx);
        } catch (error) {
          state = before;
          throw error;
        }
      }),
    };
    return {
      prisma,
      tx,
      state: () => state,
      service: new OrdersService(prisma as any, config),
    };
  }

  afterEach(() => jest.restoreAllMocks());

  it('rolls back a collision, creates a fresh code, and deducts inventory once across replay', async () => {
    const code = jest
      .spyOn(orderCodes, 'generateOrderCode')
      .mockReturnValueOnce('ABCD23')
      .mockReturnValue('WXYZ78');
    const store = storage();
    const result = await store.service.checkout(dto, context);
    expect(result.code).toBe('WXYZ78');
    expect(store.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(store.state()).toMatchObject({
      stock: 8,
      key: { order_code: 'WXYZ78', request_hash: 'hash-1' },
    });
    expect(store.state().orders).toHaveLength(1);
    expect(store.state().orders[0].payment_reference).toBe(
      'VanAn gayquyxtn27 WXYZ78',
    );
    expect(store.state().orders[0].full_name).toBe('Nguyễn Văn An');
    const replay = await store.service.checkout(dto, context);
    expect(replay.code).toBe(result.code);
    expect(code).toHaveBeenCalledTimes(2);
    expect(store.state().stock).toBe(8);
  });

  it('stops after five colliding attempts without retaining inventory, keys or orders', async () => {
    const code = jest
      .spyOn(orderCodes, 'generateOrderCode')
      .mockReturnValue('ABCD23');
    const store = storage();
    await expect(store.service.checkout(dto, context)).rejects.toMatchObject({
      status: 503,
      response: { error_code: 'ORDER_CODE_UNAVAILABLE' },
    });
    expect(code).toHaveBeenCalledTimes(5);
    expect(store.prisma.$transaction).toHaveBeenCalledTimes(5);
    expect(store.state()).toEqual({ stock: 10, key: null, orders: [] });
  });

  it('creates and replays a cash delivery without reserving stock a second time', async () => {
    jest.spyOn(orderCodes, 'generateOrderCode').mockReturnValue('WXYZ78');
    const store = storage();
    const cashRequest = { ...dto, payment_method: payment_method.CASH };
    const result = await store.service.checkout(cashRequest, context);
    const replay = await store.service.checkout(cashRequest, context);

    expect(replay.code).toBe(result.code);
    expect(store.state().orders).toHaveLength(1);
    expect(store.state().orders[0]).toMatchObject({
      payment_method: 'CASH',
      fulfillment_type: 'DELIVERY',
      address: null,
      payment_status: 'PENDING',
    });
    expect(store.state().stock).toBe(8);
    expect(store.tx.product_variants.updateMany).toHaveBeenCalledTimes(1);
  });

  it('returns the already committed idempotent order instead of retrying another code', async () => {
    const code = jest
      .spyOn(orderCodes, 'generateOrderCode')
      .mockReturnValue('WXYZ78');
    const store = storage();
    const existing = {
      code: 'STUV67',
      full_name: 'Nguyễn Văn An',
      grand_total_vnd: 40000,
      items: [],
    };
    store.prisma.idempotency_keys.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        request_hash: 'hash-1',
        order_code: existing.code,
      });
    store.prisma.orders.findFirst.mockResolvedValueOnce(existing);
    store.prisma.$transaction.mockRejectedValueOnce(
      uniqueError(['scope', 'key']),
    );
    expect((await store.service.checkout(dto, context)).code).toBe(
      existing.code,
    );
    expect(code).toHaveBeenCalledTimes(1);
    expect(store.tx.product_variants.updateMany).not.toHaveBeenCalled();
  });

  it('does not retry unrelated unique constraints', async () => {
    const code = jest
      .spyOn(orderCodes, 'generateOrderCode')
      .mockReturnValue('WXYZ78');
    const store = storage();
    store.prisma.$transaction.mockRejectedValueOnce(
      uniqueError(['another_field']),
    );
    await expect(store.service.checkout(dto, context)).rejects.toMatchObject({
      status: 500,
    });
    expect(code).toHaveBeenCalledTimes(1);
    expect(store.state()).toEqual({ stock: 10, key: null, orders: [] });
  });
});

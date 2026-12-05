import { createHash } from 'node:crypto';
import { payment_method } from '@prisma/client';
import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrdersService } from '../orders/orders.service';
import { PublicSaleDto } from './dto/public-sale.dto';
import { PublicSalesService } from './public-sales.service';
import { SaleCredentialsService } from './sale-credentials.service';

const seller = {
  credentialId: 'credential-1',
  credentialDigest: 'test-keyed-digest',
  memberId: 'member-1',
  sellerUserId: 'volunteer-1',
  sellerName: 'TNV Một',
  teamId: 'team-1',
  teamName: 'Đội Một',
};
const order = { code: 'XTN27-ABC123', grand_total_vnd: 40000 };
const payment = {
  order_code: order.code,
  payment_status: 'PENDING',
  amount_vnd: 40000,
  transfer_content: `NguyenVanA_GayquyXTN2027_${order.code}`,
};

describe('PublicSalesService', () => {
  let service: PublicSalesService;
  const credentials = { resolve: jest.fn() };
  const orders = { checkout: jest.fn(), getPaymentIntent: jest.fn() };
  const payload = (): PublicSaleDto => ({
    customer_name: 'Nguyễn Văn A',
    seller_code: 'K7M9X',
    idem_key: '11111111-1111-4111-8111-111111111111',
    items: [
      {
        variant_id: '22222222-2222-4222-8222-222222222222',
        quantity: 2,
        price_version: 1700000000,
        client_price_vnd: 20000,
      },
    ],
  });

  beforeEach(() => {
    jest.resetAllMocks();
    credentials.resolve.mockResolvedValue(seller);
    orders.checkout.mockResolvedValue(order);
    orders.getPaymentIntent.mockResolvedValue(payment);
    service = new PublicSalesService(
      credentials as unknown as SaleCredentialsService,
      orders as unknown as OrdersService,
    );
  });

  it('defaults to VietQR delivery with seller and team resolved by the server', async () => {
    const input = {
      ...payload(),
      customer_name: '  Nguyễn   Văn A  ',
      team_id: 'attacker-team',
      seller_user_id: 'attacker-user',
      fulfillment_type: 'PICKUP_SCHOOL',
      idem_scope: 'attacker-scope',
      mark_paid: true,
    };

    const result = await service.checkout(input);

    expect(orders.checkout).toHaveBeenCalledWith(
      {
        full_name: 'Nguyễn Văn A',
        items: input.items,
        idem_scope: 'public-sale',
        idem_key: input.idem_key,
        payment_method: 'VIETQR',
        fulfillment_type: 'DELIVERY',
      },
      { ...seller, requestHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
    );
    expect(orders.getPaymentIntent).toHaveBeenCalledWith(order.code);
    expect(result).toEqual({
      order,
      payment,
      seller: { name: 'TNV Một', team_name: 'Đội Một' },
    });
    expect(JSON.stringify(result)).not.toContain(input.seller_code);
    expect(JSON.stringify(result)).not.toContain('credential-1');
    expect(JSON.stringify(result)).not.toContain('test-keyed-digest');
  });

  it.each([undefined, '0901234567'])(
    'preserves the old VietQR fingerprint with phone %s and binds cash retries to their payment choice',
    async (phone) => {
      const input = { ...payload(), ...(phone && { customer_phone: phone }) };
      const legacyHash = createHash('sha256')
        .update(
          JSON.stringify({
            member_id: seller.memberId,
            seller_user_id: seller.sellerUserId,
            team_id: seller.teamId,
            customer_name: input.customer_name,
            ...(phone && { customer_phone: phone }),
            items: input.items.map((item) => ({
              variant_id: item.variant_id ?? null,
              combo_id: item.combo_id ?? null,
              quantity: item.quantity,
              price_version: item.price_version,
              client_price_vnd: item.client_price_vnd ?? null,
            })),
          }),
        )
        .digest('hex');

      await service.checkout(input);
      await service.checkout({
        ...input,
        payment_method: payment_method.VIETQR,
      });
      await service.checkout({ ...input, payment_method: payment_method.CASH });
      await service.checkout({ ...input, payment_method: payment_method.CASH });

      const hashes = orders.checkout.mock.calls.map(
        ([, context]) => context.requestHash,
      );
      expect(hashes[0]).toBe(legacyHash);
      expect(hashes[1]).toBe(legacyHash);
      expect(hashes[2]).not.toBe(legacyHash);
      expect(hashes[3]).toBe(hashes[2]);
      expect(orders.checkout.mock.calls[2][0]).toMatchObject({
        payment_method: 'CASH',
        fulfillment_type: 'DELIVERY',
      });
      expect(orders.getPaymentIntent).toHaveBeenCalledTimes(4);
    },
  );

  it('passes the customer phone to order persistence and includes it in the retry fingerprint', async () => {
    const input = { ...payload(), customer_phone: '0901234567' };
    await service.checkout(input);
    await service.checkout(input);
    await service.checkout({ ...input, customer_phone: '0901234568' });

    expect(orders.checkout.mock.calls[0][0].phone).toBe('0901234567');
    const hashes = orders.checkout.mock.calls.map(
      ([, context]) => context.requestHash,
    );
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[0]).not.toBe(hashes[2]);
  });

  it('does not touch orders when the seller code is invalid or revoked', async () => {
    const invalidCode = new ForbiddenException({
      error_code: 'SALE_CODE_INVALID',
    });
    credentials.resolve.mockRejectedValue(invalidCode);

    await expect(service.checkout(payload())).rejects.toBe(invalidCode);
    expect(orders.checkout).not.toHaveBeenCalled();
    expect(orders.getPaymentIntent).not.toHaveBeenCalled();
  });

  it('uses the same request fingerprint after whitespace normalization and item reordering', async () => {
    const input = payload();
    const combo = {
      combo_id: '33333333-3333-4333-8333-333333333333',
      quantity: 1,
      price_version: 1700000001,
      client_price_vnd: 10000,
    };

    await service.checkout({ ...input, items: [...input.items, combo] });
    await service.checkout({
      ...input,
      customer_name: '  Nguyễn   Văn A ',
      items: [combo, ...input.items],
    });

    expect(orders.checkout.mock.calls[0][1].requestHash).toBe(
      orders.checkout.mock.calls[1][1].requestHash,
    );
    expect(orders.checkout.mock.calls[0][0].idem_scope).toBe(
      orders.checkout.mock.calls[1][0].idem_scope,
    );
  });

  it('keeps the same fingerprint when a rotated code still identifies the same membership', async () => {
    const input = payload();
    credentials.resolve
      .mockResolvedValueOnce(seller)
      .mockResolvedValueOnce({ ...seller, credentialDigest: 'rotated-digest' });

    await service.checkout(input);
    await service.checkout({ ...input, seller_code: 'H8N6P' });

    expect(orders.checkout.mock.calls[0][0].idem_scope).toBe('public-sale');
    expect(orders.checkout.mock.calls[1][0].idem_scope).toBe('public-sale');
    expect(orders.checkout.mock.calls[0][1].requestHash).toBe(
      orders.checkout.mock.calls[1][1].requestHash,
    );
  });

  it('changes the fingerprint for another seller while retaining one global idempotency scope', async () => {
    const input = payload();
    credentials.resolve.mockResolvedValueOnce(seller).mockResolvedValueOnce({
      ...seller,
      memberId: 'another-member',
      sellerUserId: 'another-volunteer',
      teamId: 'another-team',
    });

    await service.checkout(input);
    await service.checkout({ ...input, seller_code: 'H8N6P' });

    expect(orders.checkout.mock.calls[0][0].idem_key).toBe(input.idem_key);
    expect(orders.checkout.mock.calls[1][0].idem_key).toBe(input.idem_key);
    expect(orders.checkout.mock.calls[0][0].idem_scope).toBe('public-sale');
    expect(orders.checkout.mock.calls[1][0].idem_scope).toBe('public-sale');
    expect(orders.checkout.mock.calls[0][1].requestHash).not.toBe(
      orders.checkout.mock.calls[1][1].requestHash,
    );
  });

  it.each([
    [
      'customer name',
      (input: PublicSaleDto) => ({ ...input, customer_name: 'Khách Khác' }),
    ],
    [
      'quantity',
      (input: PublicSaleDto) => ({
        ...input,
        items: [{ ...input.items[0], quantity: 3 }],
      }),
    ],
    [
      'price version',
      (input: PublicSaleDto) => ({
        ...input,
        items: [{ ...input.items[0], price_version: 1700000001 }],
      }),
    ],
  ])(
    'fingerprints changed %s so idempotent checkout can reject a reused key',
    async (_, change) => {
      const input = payload();

      await service.checkout(input);
      await service.checkout(change(input));

      expect(orders.checkout.mock.calls[0][1].requestHash).not.toBe(
        orders.checkout.mock.calls[1][1].requestHash,
      );
    },
  );

  it('does not recreate checkout when payment information fails after the order was created', async () => {
    const paymentError = new Error('Temporary payment lookup failure');
    orders.getPaymentIntent.mockRejectedValue(paymentError);

    await expect(service.checkout(payload())).rejects.toBe(paymentError);
    expect(orders.checkout).toHaveBeenCalledTimes(1);
    expect(orders.getPaymentIntent).toHaveBeenCalledTimes(1);
  });
});

describe('public-sale payment preflight before inventory reservation', () => {
  const context = { ...seller, requestHash: 'request-fingerprint' };
  const dto = {
    full_name: 'Nguyễn Văn An',
    idem_scope: 'public-sale',
    idem_key: '11111111-1111-4111-8111-111111111111',
    items: [{ variant_id: 'variant-1', quantity: 2, price_version: 1 }],
  };
  const config = (accountNo = '123456789') =>
    new ConfigService({
      PAYMENT_BANK_CODE: '970422',
      PAYMENT_ACCOUNT_NO: accountNo,
      PAYMENT_ACCOUNT_NAME: 'QUY XTN',
    });
  const storage = (price: number) => ({
    idempotency_keys: { findFirst: jest.fn().mockResolvedValue(null) },
    product_variants: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'variant-1',
          price_version: 1n,
          price_vnd: price,
          stock: 10,
          product: { name: 'Móc khóa' },
        },
      ]),
    },
    $transaction: jest
      .fn()
      .mockResolvedValue({ ...order, items: [], delivery_attempts: 0 }),
  });

  it.each(['12345678901234567890', '123-456', '!!!'])(
    'rejects a non-encodable bank account %s before reading/reserving an order',
    async (accountNo) => {
      const prisma = storage(20000);

      await expect(
        new OrdersService(prisma as any, config(accountNo)).checkout(
          dto,
          context,
        ),
      ).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          error_code: 'CONFIG_PAYMENT_ACCOUNT_INVALID',
        }),
      });
      expect(prisma.idempotency_keys.findFirst).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each([0, 2147483647])(
    'rejects an unpayable or database-overflowing total before inventory reservation (unit price %i)',
    async (unitPrice) => {
      const prisma = storage(unitPrice);

      await expect(
        new OrdersService(prisma as any, config()).checkout(dto, context),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          error_code: 'INVALID_ORDER_TOTAL',
        }),
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('recognizes a public sale by the presence of its snapshot even when a legacy seller name is blank', async () => {
    const prisma = {
      orders: {
        findUnique: jest.fn().mockResolvedValue({
          code: 'XTN27-ABC123',
          seller_name_snapshot: '',
          payment_status: 'PENDING',
          order_status: 'CREATED',
          grand_total_vnd: 40000,
          payment_reference: 'NguyenVanAn_GayquyXTN2027_XTN27-ABC123',
        }),
      },
    };

    const result = await new OrdersService(
      prisma as any,
      config(),
    ).getPaymentIntent('XTN27-ABC123');

    expect(result.is_public_sale).toBe(true);
  });
});

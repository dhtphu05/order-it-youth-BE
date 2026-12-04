import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { OrdersService } from './orders.service';

const creator = {
  id: 'creator-id',
  full_name: 'Nhân viên tạo đơn',
  phone: '0901234567',
  role: 'STAFF',
};
const seller = {
  credentialId: 'credential-id',
  credentialDigest: 'digest',
  memberId: 'member-id',
  sellerUserId: creator.id,
  sellerName: creator.full_name,
  teamId: 'team-id',
  teamName: 'Đội A',
  requestHash: 'fingerprint',
};
const config = new ConfigService({
  PAYMENT_BANK_CODE: '970422',
  PAYMENT_ACCOUNT_NO: '123456789',
  PAYMENT_ACCOUNT_NAME: 'QUY',
});
const request = () => ({
  idem_scope: 'checkout',
  idem_key: 'attempt-1',
  full_name: 'Nguyễn Văn An',
  items: [{ variant_id: 'variant-id', quantity: 2, price_version: 1 }],
});

function fixture() {
  const events: string[] = [];
  const tx = {
    idempotency_keys: {
      create: jest.fn(async () => {
        events.push('key');
      }),
      update: jest.fn(async () => {
        events.push('receipt');
      }),
    },
    $queryRaw: jest.fn(async (sql: TemplateStringsArray): Promise<any[]> => {
      const query = sql.join('');
      if (query.includes('FROM users')) return [creator];
      if (query.includes('sale_credentials')) return [creator];
      return [{ id: 'team-id', code: 'TEAM' }];
    }),
    teams: { findFirst: jest.fn().mockResolvedValue({ id: 'team-id' }) },
    product_variants: {
      findUnique: jest.fn().mockResolvedValue({ stock: 1 }),
      updateMany: jest.fn(async () => {
        events.push('stock');
        return { count: 1 };
      }),
    },
    orders: {
      create: jest.fn(async ({ data }) => {
        events.push('order+assignment');
        return {
          ...data,
          items: data.items.create,
          shipment: {
            ...data.shipment?.create,
            assigned_user_id: data.shipment?.create.assigned_user_id,
          },
          delivery_attempts: 0,
        };
      }),
    },
  };
  const prisma = {
    idempotency_keys: { findFirst: jest.fn().mockResolvedValue(null) },
    orders: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(),
    },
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
    teams: { findFirst: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const service = new OrdersService(prisma as any, config);
  const checkout = (
    dto = request(),
    context?: typeof seller,
    actor: { userId: string } | undefined = { userId: creator.id },
  ) => (service.checkout as any)(dto, context, actor);
  return { tx, prisma, service, checkout, events };
}

describe('Checkout creator responsibility', () => {
  it('rejects ordinary anonymous checkout before reading or reserving storage', async () => {
    const { service, prisma } = fixture();
    await expect(service.checkout(request())).rejects.toMatchObject({
      status: 401,
    });
    expect(prisma.idempotency_keys.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['DELIVERY', 'PICKUP_SCHOOL'] as const)(
    'assigns %s to the authenticated creator in the same order write',
    async (fulfillment_type) => {
      const { checkout, tx, events } = fixture();
      const response = await checkout({
        ...request(),
        fulfillment_type,
      } as any);
      expect(tx.orders.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            fulfillment_type,
            created_by_user_id: creator.id,
            team_id: 'team-id',
            shipment: {
              create: {
                status: 'ASSIGNED',
                assigned_user_id: creator.id,
                assigned_name: creator.full_name,
                assigned_phone: creator.phone,
              },
            },
          }),
        }),
      );
      expect(events).toEqual(['key', 'stock', 'order+assignment', 'receipt']);
      expect(response.created_by_user_id).toBe(creator.id);
    },
  );

  it('ignores a spoofed body creator and uses trusted identity', async () => {
    const { checkout, tx } = fixture();
    await checkout({
      ...request(),
      created_by_user_id: 'victim',
      actor_id: 'victim',
    } as any);
    expect(tx.orders.create.mock.calls[0][0].data.created_by_user_id).toBe(
      creator.id,
    );
  });

  it('uses the trusted public-sale seller for pickup responsibility and retains attribution', async () => {
    const { checkout, tx } = fixture();
    await checkout({ ...request(), idem_scope: 'public-sale' }, seller, {
      userId: 'unrelated-jwt-user',
    });
    expect(tx.orders.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          fulfillment_type: 'PICKUP_SCHOOL',
          created_by_user_id: creator.id,
          seller_user_id: creator.id,
          shipment: {
            create: expect.objectContaining({
              assigned_user_id: creator.id,
              status: 'ASSIGNED',
            }),
          },
        }),
      }),
    );
    const lock = tx.$queryRaw.mock.calls[0];
    expect(lock[0].join('')).toContain('FOR SHARE OF sc, m, t, u');
    expect(lock).toEqual(
      expect.arrayContaining([
        seller.memberId,
        seller.sellerUserId,
        seller.teamId,
      ]),
    );
  });

  it('rejects a revoked or now ineligible public-sale creator before stock writes', async () => {
    const { checkout, tx } = fixture();
    tx.$queryRaw.mockResolvedValue([]);
    await expect(
      checkout({ ...request(), idem_scope: 'public-sale' }, seller),
    ).rejects.toMatchObject({ status: 403 });
    expect(tx.product_variants.updateMany).not.toHaveBeenCalled();
  });

  it.each([undefined, 'FOREIGN'])(
    'rejects STAFF without an eligible own active team (requested %s)',
    async (team_ref_code) => {
      const { checkout, tx, prisma } = fixture();
      tx.$queryRaw.mockResolvedValueOnce([creator]).mockResolvedValueOnce([]);
      await expect(
        checkout({ ...request(), team_ref_code } as any),
      ).rejects.toMatchObject({ status: 403 });
      expect(tx.product_variants.updateMany).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    },
  );

  it('selects STAFF own active membership with role and team locks', async () => {
    const { checkout, tx } = fixture();
    await checkout();
    const sql = tx.$queryRaw.mock.calls[1][0].join('');
    expect(sql).toContain('m.user_id = ');
    expect(sql).toContain("m.role IN ('STAFF', 'MANAGER')");
    expect(sql).toContain('t.is_active = TRUE');
    expect(sql).toContain('FOR SHARE OF m, t');
  });

  it('retains a valid own referral team for STAFF', async () => {
    const { checkout, tx } = fixture();
    await checkout({ ...request(), team_ref_code: 'TEAM' } as any);
    expect(tx.orders.create.mock.calls[0][0].data.team_assignment_source).toBe(
      'REFERRAL',
    );
    expect(tx.$queryRaw.mock.calls[1]).toEqual(
      expect.arrayContaining(['TEAM']),
    );
  });

  it('assigns an ADMIN creator to self without requiring staff membership', async () => {
    const { checkout, tx } = fixture();
    tx.$queryRaw
      .mockResolvedValueOnce([{ ...creator, role: 'ADMIN' }])
      .mockResolvedValueOnce([{ id: 'team-id', code: 'TEAM' }]);
    await checkout();
    expect(
      tx.orders.create.mock.calls[0][0].data.shipment.create.assigned_user_id,
    ).toBe(creator.id);
    expect(
      tx.$queryRaw.mock.calls.map(([sql]) => sql.join('')).join('\n'),
    ).not.toContain('m.user_id');
  });

  it('rejects ADMIN checkout without an active team before stock or order writes', async () => {
    const { checkout, tx } = fixture();
    tx.$queryRaw
      .mockResolvedValueOnce([{ ...creator, role: 'ADMIN' }])
      .mockResolvedValueOnce([]);
    await expect(checkout()).rejects.toMatchObject({
      status: 403,
      response: { message: 'CHECKOUT_TEAM_NOT_ALLOWED' },
    });
    expect(tx.product_variants.updateMany).not.toHaveBeenCalled();
    expect(tx.orders.create).not.toHaveBeenCalled();
    expect(tx.idempotency_keys.update).not.toHaveBeenCalled();
  });

  it('retains an ADMIN explicit active referral team while assigning self', async () => {
    const { checkout, tx } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([{ ...creator, role: 'ADMIN' }]);
    await checkout({ ...request(), team_ref_code: 'TEAM' } as any);
    expect(tx.orders.create.mock.calls[0][0].data).toMatchObject({
      created_by_user_id: creator.id,
      team_id: 'team-id',
      team_assignment_source: 'REFERRAL',
    });
  });

  it('rejects an ADMIN target team deactivated between selection and the lock', async () => {
    const { checkout, tx } = fixture();
    tx.$queryRaw
      .mockResolvedValueOnce([{ ...creator, role: 'ADMIN' }])
      .mockResolvedValueOnce([{ id: 'team-id' }])
      .mockResolvedValueOnce([]);
    await expect(checkout()).rejects.toMatchObject({ status: 403 });
    expect(tx.product_variants.updateMany).not.toHaveBeenCalled();
    expect(tx.orders.create).not.toHaveBeenCalled();
  });

  it('rejects missing or unsupported creator accounts inside the transaction', async () => {
    const { checkout, tx } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(checkout()).rejects.toMatchObject({ status: 403 });
    expect(tx.product_variants.updateMany).not.toHaveBeenCalled();
  });

  it('rolls back idempotency and stock if nested responsibility creation fails', async () => {
    const { checkout, tx, prisma } = fixture();
    const committed = { keys: 0, stock: 10, orders: 0 };
    prisma.$transaction.mockImplementation(async (work) => {
      const draft = { ...committed };
      tx.idempotency_keys.create.mockImplementation(async () => {
        draft.keys += 1;
      });
      tx.product_variants.updateMany.mockImplementation(async () => {
        draft.stock -= 2;
        return { count: 1 };
      });
      tx.orders.create.mockRejectedValue(
        new Error('nested shipment creation failed'),
      );
      const result = await work(tx);
      Object.assign(committed, draft);
      return result;
    });
    await expect(checkout()).rejects.toMatchObject({ status: 500 });
    expect(committed).toEqual({ keys: 0, stock: 10, orders: 0 });
    expect(tx.idempotency_keys.update).not.toHaveBeenCalled();
  });

  it('does not create a responsibility when stock becomes unavailable inside the transaction', async () => {
    const { checkout, tx } = fixture();
    tx.product_variants.updateMany.mockResolvedValue({ count: 0 });
    await expect(checkout()).rejects.toMatchObject({
      status: 409,
      response: { error_code: 'OUT_OF_STOCK' },
    });
    expect(tx.product_variants.findUnique).toHaveBeenCalledWith({
      where: { id: 'variant-id' },
      select: { stock: true },
    });
    expect(tx.orders.create).not.toHaveBeenCalled();
    expect(tx.idempotency_keys.update).not.toHaveBeenCalled();
  });

  it('replays after handover without assigning back to the creator or modifying stock', async () => {
    const { checkout, prisma, tx } = fixture();
    prisma.idempotency_keys.findFirst.mockResolvedValue({
      order_code: 'ORD-EXISTING',
    } as any);
    prisma.orders.findFirst.mockResolvedValue({
      code: 'ORD-EXISTING',
      created_by_user_id: creator.id,
      fulfillment_type: 'PICKUP_SCHOOL',
      items: [],
      shipment: { assigned_user_id: 'new-owner', status: 'IN_TRANSIT' },
    });
    const response = await checkout();
    expect(response.created_by_user_id).toBe(creator.id);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.orders.create).not.toHaveBeenCalled();
    expect(tx.product_variants.updateMany).not.toHaveBeenCalled();
  });

  it('replays public-sale pickup after handover without resetting the current assignee or stage', async () => {
    const { checkout, prisma, tx } = fixture();
    prisma.idempotency_keys.findFirst.mockResolvedValue({
      order_code: 'SALE-EXISTING',
      request_hash: seller.requestHash,
    } as any);
    prisma.orders.findFirst.mockResolvedValue({
      code: 'SALE-EXISTING',
      created_by_user_id: creator.id,
      seller_user_id: creator.id,
      fulfillment_type: 'PICKUP_SCHOOL',
      items: [],
      shipment: { assigned_user_id: 'new-owner', status: 'IN_TRANSIT' },
    });
    const response = await checkout(
      { ...request(), idem_scope: 'public-sale' },
      seller,
    );
    expect(response.created_by_user_id).toBe(creator.id);
    expect(response.fulfillment_type).toBe('PICKUP_SCHOOL');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.orders.create).not.toHaveBeenCalled();
  });

  it('rejects a public-sale replay whose persisted creator is a different person', async () => {
    const { checkout, prisma } = fixture();
    prisma.idempotency_keys.findFirst.mockResolvedValue({
      order_code: 'SALE-EXISTING',
      request_hash: seller.requestHash,
    } as any);
    prisma.orders.findFirst.mockResolvedValue({
      created_by_user_id: 'different-creator',
      items: [],
    });
    await expect(
      checkout({ ...request(), idem_scope: 'public-sale' }, seller),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([null, 'other-creator'])(
    'does not infer historical or foreign creator from an ordinary replay (%s)',
    async (created_by_user_id) => {
      const { checkout, prisma } = fixture();
      prisma.idempotency_keys.findFirst.mockResolvedValue({
        order_code: 'ORD-EXISTING',
      } as any);
      prisma.orders.findFirst.mockResolvedValue({
        created_by_user_id,
        items: [],
      });
      await expect(checkout()).rejects.toMatchObject({ status: 403 });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it('checks creator ownership on the concurrent idempotency retry path too', async () => {
    const { checkout, prisma } = fixture();
    prisma.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    prisma.idempotency_keys.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ order_code: 'OTHER' } as any);
    prisma.orders.findFirst.mockResolvedValue({
      created_by_user_id: 'other-creator',
      items: [],
    });
    await expect(checkout()).rejects.toMatchObject({ status: 403 });
  });
});

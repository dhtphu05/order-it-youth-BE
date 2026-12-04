import { AdminOrdersService } from './admin-orders.service';

describe('pending volunteer-sale cancellation', () => {
  it('restores variant and combo stock once inside the cancelling transaction', async () => {
    const order = {
      id: 'order-id',
      code: 'XTN27-ABC',
      order_status: 'CREATED',
      payment_status: 'PENDING',
      seller_name_snapshot: 'TNV A',
      stock_restored_at: null,
    };
    const tx = {
      orders: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest
          .fn()
          .mockResolvedValue({ ...order, order_status: 'CANCELLED' }),
      },
      order_items: {
        findMany: jest.fn().mockResolvedValue([
          { variant_id: 'variant-a', quantity: 2 },
          {
            combo_id: 'combo',
            quantity: 3,
            component_snapshot: [{ variant_id: 'variant-b', quantity: 2 }],
          },
        ]),
      },
      product_variants: { update: jest.fn().mockResolvedValue({}) },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      orders: { findUnique: jest.fn().mockResolvedValue(order) },
      $transaction: jest.fn(async (work) => work(tx)),
    };
    const service = new AdminOrdersService(prisma as any, {} as any);
    await service.cancel(order.code, { reason: 'Khách không thanh toán' });
    expect(tx.orders.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: order.id,
          order_status: 'CREATED',
          payment_status: 'PENDING',
          stock_restored_at: null,
        }),
      }),
    );
    expect(tx.product_variants.update).toHaveBeenCalledWith({
      where: { id: 'variant-a' },
      data: { stock: { increment: 2 } },
    });
    expect(tx.product_variants.update).toHaveBeenCalledWith({
      where: { id: 'variant-b' },
      data: { stock: { increment: 6 } },
    });
  });

  it('does not restore inventory if payment confirmation wins the race', async () => {
    const order = {
      id: 'order-id',
      code: 'XTN27-ABC',
      order_status: 'CREATED',
      payment_status: 'PENDING',
      seller_name_snapshot: 'TNV A',
      stock_restored_at: null,
    };
    const tx = {
      orders: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      product_variants: { update: jest.fn() },
    };
    const prisma = {
      orders: { findUnique: jest.fn().mockResolvedValue(order) },
      $transaction: jest.fn(async (work) => work(tx)),
    };
    await expect(
      new AdminOrdersService(prisma as any, {} as any).cancel(order.code, {
        reason: 'Hủy',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(tx.product_variants.update).not.toHaveBeenCalled();
  });
});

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
        update: jest.fn().mockResolvedValue({}),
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
      warehouse_batch_orders: { findUnique: jest.fn().mockResolvedValue(null) },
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
    expect(tx.orders.update).toHaveBeenCalledWith({
      where: { id: order.id },
      data: { stock_restored_at: expect.any(Date) },
    });
  });

  it('cancels a handed-over sale without returning its stock, including on retry', async () => {
    const order = {
      id: 'warehouse-order-id',
      code: 'XTN27-WH',
      order_status: 'CREATED',
      payment_status: 'PENDING',
      seller_name_snapshot: 'TNV A',
      stock_restored_at: null,
    };
    const cancelledOrder = {
      ...order,
      order_status: 'CANCELLED',
      payments: [],
    };
    const warehouse = { id: 'row', batch: { workflow_version: 1 } };
    const tx = {
      orders: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
        findUnique: jest.fn().mockResolvedValue(cancelledOrder),
      },
      warehouse_batch_orders: {
        findUnique: jest.fn().mockResolvedValue({ status: 'HANDED_OVER' }),
      },
      order_items: { findMany: jest.fn() },
      product_variants: { update: jest.fn() },
      audit_logs: { create: jest.fn() },
    };
    const prisma = {
      orders: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(order)
          .mockResolvedValue({
            ...cancelledOrder,
            warehouse_batch_order: warehouse,
          }),
      },
      $transaction: jest.fn(async (work) => work(tx)),
    };
    const service = new AdminOrdersService(prisma as any, {} as any);

    await expect(
      service.cancel(order.code, { reason: 'Khách hủy' }),
    ).resolves.toMatchObject(cancelledOrder);
    await expect(
      service.cancel(order.code, { reason: 'Khách hủy' }),
    ).resolves.toMatchObject(cancelledOrder);

    expect(tx.orders.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.orders.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          order_status: 'CANCELLED',
          cancelled_at: expect.any(Date),
          cancelled_reason: 'Khách hủy',
        },
      }),
    );
    expect(tx.orders.update).not.toHaveBeenCalled();
    expect(tx.product_variants.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          details: {
            code: order.code,
            reason: 'Khách hủy',
            warehouse_handed_over: true,
            restored_variants: {},
          },
        }),
      }),
    );
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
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
      orders: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findUnique: jest.fn().mockResolvedValue({
          ...order,
          order_status: 'PAID',
          payment_status: 'SUCCESS',
        }),
      },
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

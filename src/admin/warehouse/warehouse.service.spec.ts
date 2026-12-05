import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { WarehouseController } from './warehouse.controller';
import { WarehouseService } from './warehouse.service';

describe('legacy warehouse history', () => {
  it('keeps actual TNV and timestamp and carries the link for converted orders', async () => {
    const recordedAt = new Date('2026-12-05T03:00:00Z');
    const rows = [
      {
        id: 'old-row',
        code: 'OLD-HANDED',
        order_id: 'order',
        recipient_id: 'volunteer',
        recipient_name: 'TNV trước đây',
        status: 'HANDED_OVER',
        handed_over_at: recordedAt,
        handed_over_by: 'Thủ kho',
        order: null,
        items: [],
      },
      {
        id: 'moved-row',
        code: 'OLD-WAITING',
        order_id: null,
        status: 'WAITING',
        order: null,
        items: [],
        legacy_moved_to_batch_id: 'new-batch',
      },
    ];
    const findUnique = jest.fn().mockResolvedValue({
      id: 'old-batch',
      name: 'Đợt cũ',
      created_at: recordedAt,
      orders: rows,
    });
    const service = new WarehouseService({
      warehouse_batches: { findUnique },
    } as unknown as PrismaService);
    const history = await service.batch('old-batch');
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'old-batch', workflow_version: 1 },
      }),
    );
    expect(history.handed_over).toBe(1);
    expect(history.orders[0]).toMatchObject({
      recipient_name: 'TNV trước đây',
      handed_over_at: recordedAt.toISOString(),
    });
    expect(history.orders[1]).toMatchObject({
      unavailable: true,
      moved_to_batch_id: 'new-batch',
    });
  });

  it('reads cash markers from live orders in legacy warehouse history', async () => {
    const findUnique = jest.fn().mockResolvedValue({
      id: 'legacy',
      name: 'Kho cũ',
      created_at: new Date(),
      orders: [
        {
          id: 'row',
          code: 'ABC234',
          items: [],
          status: 'HANDED_OVER',
          order: {
            order_status: 'FULFILLED',
            payment_status: 'SUCCESS',
            payment_method: 'CASH',
          },
        },
      ],
    });
    const service = new WarehouseService({
      warehouse_batches: { findUnique },
    } as unknown as PrismaService);
    const result = await service.batch('legacy');
    expect(result.orders[0]).toMatchObject({
      paymentMethod: 'CASH',
      payment_status: 'SUCCESS',
    });
    expect(
      findUnique.mock.calls[0][0].include.orders.include.order.select,
    ).toMatchObject({ payment_method: true });
  });

  it('routes legacy writers to the team warehouse flow', () => {
    const controller = new WarehouseController({} as WarehouseService);
    expect(() => controller.create()).toThrow(ConflictException);
    expect(() => controller.updateOrders()).toThrow(ConflictException);
  });
});

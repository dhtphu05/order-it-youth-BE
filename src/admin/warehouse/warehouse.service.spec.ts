import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { WarehouseService } from './warehouse.service';

const actor = { id: 'warehouse-user', full_name: 'Thủ kho' };
const recordedAt = new Date('2026-12-05T03:00:00Z');

function row(id: string, status: 'WAITING' | 'NEEDS_STOCK' | 'HANDED_OVER') {
  return {
    id,
    order_id: id,
    code: id,
    recipient_id: 'volunteer',
    recipient_name: 'TNV nhận hàng',
    status,
    order: { order_status: 'PAID', payment_status: 'SUCCESS' },
    handed_over_at: status === 'HANDED_OVER' ? recordedAt : null,
    handed_over_by: status === 'HANDED_OVER' ? actor.full_name : null,
    items: [],
  };
}

function fixture(rows: ReturnType<typeof row>[]) {
  const orderRows = {
    findMany: jest.fn().mockResolvedValue(rows),
    updateMany: jest.fn(),
  };
  const tx = {
    $queryRaw: jest.fn(),
    warehouse_batch_orders: orderRows,
  };
  const db = {
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    warehouse_batches: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'batch',
        name: 'Đợt sáng',
        created_at: recordedAt,
        orders: rows,
      }),
    },
  };
  return {
    service: new WarehouseService(db as unknown as PrismaService),
    writes: orderRows.updateMany,
  };
}

describe('warehouse handover safeguards', () => {
  it('rejects the entire group when one selected order still needs stock', async () => {
    const { service, writes } = fixture([
      row('ready', 'WAITING'),
      row('short', 'NEEDS_STOCK'),
    ]);
    await expect(
      service.updateOrders(
        'batch',
        { rowIds: ['ready', 'short'], status: 'HANDED_OVER' },
        actor,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(writes).not.toHaveBeenCalled();
  });

  it('leaves the actor and timestamp intact on handover retry', async () => {
    const { service, writes } = fixture([row('ready', 'HANDED_OVER')]);
    const updated = await service.updateOrders(
      'batch',
      { rowIds: ['ready'], status: 'HANDED_OVER' },
      { id: 'another-user', full_name: 'Người khác' },
    );
    expect(updated.orders[0].handed_over_at).toBe(recordedAt.toISOString());
    expect(updated.orders[0].handed_over_by).toBe(actor.full_name);
    expect(writes).not.toHaveBeenCalled();
  });
});

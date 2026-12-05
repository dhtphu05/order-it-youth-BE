import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const teamWarehouseOrderFilter = {
  warehouse_batch_order: { is: { batch: { workflow_version: 2 } } },
} satisfies Prisma.ordersWhereInput;

export async function assertLegacyFulfilment(
  tx: Prisma.TransactionClient,
  orderId: string,
) {
  const row = await tx.warehouse_batch_orders.findUnique({
    where: { order_id: orderId },
    select: { batch: { select: { workflow_version: true } } },
  });
  if (row?.batch.workflow_version === 2) throw teamWarehouseConflict();
}

export function teamWarehouseConflict() {
  return new ConflictException({
    error_code: 'WAREHOUSE_FLOW_REQUIRED',
    message:
      'Đơn đang theo dõi trong kho đội. Hãy thao tác từ màn kho hoặc Đơn của tôi.',
  });
}

export async function assertWarehouseAllowsDelete(
  tx: Prisma.TransactionClient,
  orderId: string,
) {
  const row = await tx.warehouse_batch_orders.findUnique({
    where: { order_id: orderId },
    select: { id: true },
  });
  if (row) {
    throw new ConflictException({
      error_code: 'WAREHOUSE_ORDER_CANNOT_BE_DELETED',
      message: 'Đơn đã vào đợt kho cần được giữ lại để đối soát.',
    });
  }
}

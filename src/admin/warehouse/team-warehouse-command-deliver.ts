import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  canRecordDeliveryBeforeHandover,
  deliveryStateChanged,
  warehouseDeliveryAction,
} from './team-warehouse-delivery-state';
import {
  auditWarehouse,
  lockMember,
  lockSupplyTeam,
  lockWarehouseOrders,
} from './team-warehouse-stock';

type DeliveryConfirmation = {
  actorId: string;
  teamId: string;
  orderId: string;
  expectedDeliveryAttempts?: number;
  allowUnrecordedHandover: boolean;
};

const done = { ok: true } as const;

export async function confirmWarehouseDelivery(
  tx: Prisma.TransactionClient,
  {
    actorId,
    teamId,
    orderId,
    expectedDeliveryAttempts,
    allowUnrecordedHandover,
  }: DeliveryConfirmation,
) {
  if (allowUnrecordedHandover && expectedDeliveryAttempts === undefined) {
    throw new BadRequestException(
      'Hãy tải lại đơn trước khi xác nhận giao khách.',
    );
  }

  await lockWarehouseOrders(tx, [orderId]);
  const row = await tx.warehouse_batch_orders.findUnique({
    where: { order_id: orderId },
    include: {
      batch: {
        select: { workflow_version: true, team_id: true, leader_id: true },
      },
      order: { include: { shipment: true } },
      lines: {
        select: { variant_id: true, quantity: true, volunteer_qty: true },
      },
    },
  });
  if (!allowUnrecordedHandover && row?.batch.workflow_version !== 2) {
    throw new NotFoundException('Đơn chưa thuộc đợt của trưởng nhóm.');
  }

  const order = row
    ? row.order
    : await tx.orders.findUnique({
        where: { id: orderId },
        include: { shipment: true },
      });
  if (
    order?.team_id !== teamId ||
    (row && row.batch.team_id !== teamId) ||
    (allowUnrecordedHandover
      ? order.shipment?.assigned_user_id !== actorId
      : row?.volunteer_id !== actorId)
  ) {
    throw new ForbiddenException(
      allowUnrecordedHandover
        ? 'Bạn chỉ cập nhật giao khách cho đơn được giao cho mình.'
        : 'Bạn chỉ cập nhật giao khách cho đơn đã bàn giao cho mình.',
    );
  }
  if (row && (row.batch.workflow_version !== 2 || !row.batch.leader_id)) {
    throw deliveryStateChanged();
  }
  await lockSupplyTeam(tx, teamId);
  await lockMember(tx, teamId, actorId);

  if (
    expectedDeliveryAttempts !== undefined &&
    order.delivery_attempts !== expectedDeliveryAttempts
  ) {
    throw deliveryStateChanged();
  }
  if (
    !order.deleted_at &&
    !order.stock_restored_at &&
    (row?.customer_handed_over_at ||
      (
        order.order_status === 'FULFILLED' &&
        order.shipment?.status === 'DELIVERED' &&
        (row || order.seller_user_id || order.seller_name_snapshot)))
  )
    return done;

  const beforeHandover =
    allowUnrecordedHandover &&
    canRecordDeliveryBeforeHandover(order, actorId, row);
  if (!beforeHandover) {
    if (!row || warehouseDeliveryAction(row, actorId) !== 'READY')
      throw deliveryStateChanged();
    for (const line of row.lines) {
      await tx.warehouse_order_lines.update({
        where: {
          row_id_variant_id: { row_id: row.id, variant_id: line.variant_id },
        },
        data: { volunteer_qty: 0, customer_qty: line.volunteer_qty },
      });
    }
  }

  const now = new Date();
  await tx.orders.update({
    where: { id: orderId },
    data: { order_status: 'FULFILLED', fulfilled_at: now },
  });
  await tx.shipments.update({
    where: { order_id: orderId },
    data: { status: 'DELIVERED', delivered_at: now },
  });
  if (row) {
    await tx.warehouse_batch_orders.update({
      where: { id: row.id },
      data: { customer_handed_over_at: now },
    });
  }
  await auditWarehouse(
    tx,
    actorId,
    'TEAM_WAREHOUSE_DELIVERED_CUSTOMER',
    orderId,
    {
      batch_id: row?.batch_id ?? null,
      ...(beforeHandover && { before_handover: true, volunteer_id: actorId }),
    },
  );
  return done;
}

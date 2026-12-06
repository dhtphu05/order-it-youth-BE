import type { OrderStatus, shipment_status } from '@prisma/client';

type Custody = {
  status: string;
  volunteer_id: string | null;
  volunteer_handed_over_at: Date | null;
  lines: { quantity: number; volunteer_qty: number }[];
};

type OpenOrder = {
  order_status: OrderStatus;
  deleted_at: Date | null;
  stock_restored_at: Date | null;
};

type OrderRow = {
  bombed_at: Date | null;
  customer_handed_over_at: Date | null;
  order: OpenOrder | null;
};

type DeliveryRow = Custody &
  OrderRow & {
    order:
      | (OpenOrder & {
          shipment: {
            status: shipment_status;
            assigned_user_id: string | null;
          } | null;
        })
      | null;
  };

export function hasCompleteWarehouseHandover(row: Custody): boolean {
  return Boolean(
    row.status === 'HANDED_OVER' &&
      row.volunteer_id &&
      row.volunteer_handed_over_at &&
      row.lines.length &&
      row.lines.every(
        (line) => line.quantity > 0 && line.volunteer_qty === line.quantity,
      ),
  );
}

export function isWarehouseDeliveryOpen(row: OrderRow): boolean {
  return Boolean(
    row.order &&
      !row.bombed_at &&
      !row.customer_handed_over_at &&
      !row.order.deleted_at &&
      !row.order.stock_restored_at &&
      row.order.order_status !== 'CANCELLED' &&
      row.order.order_status !== 'FULFILLED',
  );
}

export function warehouseDeliveryAction(
  row: DeliveryRow,
  actorId: string | null,
): 'READY' | 'FAILED' | null {
  const shipment = row.order?.shipment;
  if (
    !actorId ||
    actorId !== row.volunteer_id ||
    shipment?.assigned_user_id !== actorId ||
    !isWarehouseDeliveryOpen(row) ||
    !hasCompleteWarehouseHandover(row)
  ) {
    return null;
  }
  if (
    row.order?.order_status === 'DELIVERY_FAILED' ||
    shipment.status === 'FAILED'
  ) {
    return 'FAILED';
  }
  return shipment.status === 'ASSIGNED' || shipment.status === 'IN_TRANSIT'
    ? 'READY'
    : null;
}

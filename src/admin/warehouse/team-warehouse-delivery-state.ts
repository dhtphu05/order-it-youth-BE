import { ConflictException } from '@nestjs/common';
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

type ShipmentOrder = OpenOrder & {
  shipment: {
    status: shipment_status;
    assigned_user_id: string | null;
  } | null;
};

type OrderTeam = { team_id: string | null };
type VolunteerShipmentOrder = ShipmentOrder & OrderTeam & {
  seller_user_id: string | null;
  seller_name_snapshot: string | null;
  delivery_failed_at?: Date | null;
};

type OrderRow = {
  bombed_at: Date | null;
  customer_handed_over_at: Date | null;
  order: OpenOrder | null;
};

type UnconfirmedHandover = Omit<Custody, 'lines'> &
  Omit<OrderRow, 'order'> & {
    batch: OrderTeam & { workflow_version: number };
  };

type DeliveryRow = Custody & OrderRow & { order: ShipmentOrder | null };

export function isCompletedWarehouseOrder(order: {
  order_status: OrderStatus;
  shipment: { status: shipment_status } | null;
}) {
  return order.order_status === 'FULFILLED' || order.shipment?.status === 'DELIVERED';
}

export function isCompletedVolunteerShipment(order: Pick<VolunteerShipmentOrder,
  'order_status' | 'shipment' | 'seller_user_id' | 'seller_name_snapshot'
>) {
  return Boolean(
    (order.seller_user_id || order.seller_name_snapshot) &&
    order.order_status === 'FULFILLED' &&
    order.shipment?.status === 'DELIVERED' &&
    order.shipment.assigned_user_id,
  );
}

export function warehouseDispatchStatus(row: {
  status: string;
  order: VolunteerShipmentOrder | null;
  batch: OrderTeam;
  lines: { central_qty: number }[];
} & OrderRow) {
  const { order } = row;
  if (
    !order || order.team_id !== row.batch.team_id ||
    row.status === 'HANDED_OVER' || !row.lines.some(line => line.central_qty > 0)
  ) return null;
  if (
    !isWarehouseDeliveryOpen(row) &&
    (!isCompletedVolunteerShipment(order) || row.bombed_at || order.deleted_at || order.stock_restored_at)
  ) return null;
  return row.status === 'NEEDS_STOCK' ? 'NEEDS_STOCK' : 'WAITING';
}

export function deliveryStateChanged() {
  return new ConflictException({
    error_code: 'DELIVERY_STATE_CHANGED',
    message:
      'Tiến độ giao khách đã thay đổi. Hãy tải lại đơn trước khi thao tác.',
  });
}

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

function awaitsVolunteerHandover(
  row: UnconfirmedHandover,
  teamId: string | null,
) {
  return Boolean(
    teamId &&
      row.batch.workflow_version === 2 &&
      row.batch.team_id === teamId &&
      row.status === 'HANDED_OVER' &&
      !row.bombed_at &&
      !row.volunteer_id &&
      !row.volunteer_handed_over_at,
  );
}

export function canRecordDeliveryBeforeHandover(
  order: VolunteerShipmentOrder | null,
  actorId: string | null,
  row?: UnconfirmedHandover | null,
): boolean {
  if (!row) return unbatchedDeliveryAction(order, actorId) === 'READY';
  if (
    !actorId ||
    !order?.team_id ||
    order.shipment?.assigned_user_id !== actorId ||
    !isWarehouseDeliveryOpen({
      order,
      bombed_at: row.bombed_at,
      customer_handed_over_at: row.customer_handed_over_at,
    }) ||
    order.order_status === 'DELIVERY_FAILED' ||
    (order.shipment.status !== 'ASSIGNED' &&
      order.shipment.status !== 'IN_TRANSIT')
  )
    return false;

  return awaitsVolunteerHandover(row, order.team_id) ||
    warehouseDeliveryAttemptBeforeHandover(row, order, actorId) === 'READY';
}

export function warehouseDeliveryAttemptBeforeHandover(
  row: UnconfirmedHandover,
  order: VolunteerShipmentOrder | null,
  actorId: string | null,
): 'READY' | 'FAILED' | null {
  const shipment = order?.shipment;
  if (
    !actorId || !order?.team_id || shipment?.assigned_user_id !== actorId ||
    row.batch.workflow_version !== 2 || row.batch.team_id !== order.team_id ||
    row.volunteer_id || row.volunteer_handed_over_at ||
    !isWarehouseDeliveryOpen({ ...row, order })
  ) return null;
  if (order.order_status === 'DELIVERY_FAILED' || shipment.status === 'FAILED') return 'FAILED';
  if (shipment.status === 'IN_TRANSIT' || (shipment.status === 'ASSIGNED' && order.delivery_failed_at)) return 'READY';
  return null;
}

export function unbatchedDeliveryAction(
  order: VolunteerShipmentOrder | null,
  actorId: string | null,
): 'READY' | 'FAILED' | null {
  if (
    !actorId ||
    !order?.team_id ||
    !(order.seller_user_id || order.seller_name_snapshot) ||
    order.shipment?.assigned_user_id !== actorId ||
    !isWarehouseDeliveryOpen({
      order,
      bombed_at: null,
      customer_handed_over_at: null,
    })
  )
    return null;

  const status = order.shipment.status;
  if (status === 'FAILED') return 'FAILED';
  if (status !== 'ASSIGNED' && status !== 'IN_TRANSIT') return null;
  return order.order_status === 'DELIVERY_FAILED' ? 'FAILED' : 'READY';
}

export function warehouseHandoverReconciliationVolunteer(
  row: UnconfirmedHandover & {
    order: (ShipmentOrder & OrderTeam) | null;
    lines: { quantity: number; leader_qty: number }[];
  },
): string | null {
  const { order, lines } = row;
  if (
    order?.order_status !== 'FULFILLED' ||
    order.shipment?.status !== 'DELIVERED' ||
    order.deleted_at ||
    order.stock_restored_at ||
    !awaitsVolunteerHandover(row, order.team_id) ||
    !lines.length ||
    lines.some(
      (line) => line.quantity <= 0 || line.leader_qty !== line.quantity,
    )
  )
    return null;

  return order.shipment.assigned_user_id;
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

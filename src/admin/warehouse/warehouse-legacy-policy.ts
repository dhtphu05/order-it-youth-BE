import { ConflictException } from '@nestjs/common';
import { OrderStatus, Prisma, shipment_status } from '@prisma/client';
import { warehouseDeliveryAction } from './team-warehouse-delivery-state';

export const teamWarehouseOrderFilter = {
  warehouse_batch_order: { is: { batch: { workflow_version: 2 } } },
} satisfies Prisma.ordersWhereInput;

// Match the DELIVERED badge for both current warehouse and legacy orders.
export const deliveredOrdersWhere = {
  deleted_at: null,
  order_status: { not: OrderStatus.CANCELLED },
  warehouse_batch_order: { isNot: { bombed_at: { not: null } } },
  OR: [
    { order_status: OrderStatus.FULFILLED },
    { shipment: { status: shipment_status.DELIVERED } },
    { warehouse_batch_order: { customer_handed_over_at: { not: null } } },
  ],
} satisfies Prisma.ordersWhereInput;

export const orderDeliveryWarehouseSelection = {
  id: true,
  batch_id: true,
  status: true,
  handed_over_at: true,
  recipient_id: true,
  volunteer_id: true,
  volunteer_handed_over_at: true,
  customer_handed_over_at: true,
  bombed_at: true,
  batch: { select: { workflow_version: true, team_id: true } },
  lines: { select: { quantity: true, volunteer_qty: true } },
} satisfies Prisma.warehouse_batch_ordersSelect;

type WarehouseDeliveryRow = Partial<
  Prisma.warehouse_batch_ordersGetPayload<{
    select: typeof orderDeliveryWarehouseSelection;
  }>
>;

type DeliveryOrder = {
  order_status: OrderStatus;
  team_id?: string | null;
  seller_name_snapshot?: string | null;
  seller_user_id?: string | null;
  deleted_at?: Date | null;
  stock_restored_at?: Date | null;
  shipment?: {
    status?: shipment_status;
    assigned_user_id?: string | null;
  } | null;
  warehouse_batch_order?: WarehouseDeliveryRow | null;
};

export const deliveryStatuses = [
  'WAITING_HANDOVER',
  'UNASSIGNED',
  'READY',
  'IN_TRANSIT',
  'FAILED',
  'DELIVERED',
  'CANCELLED',
] as const;
export type DeliveryStatus = (typeof deliveryStatuses)[number];

export function isVolunteerSale(
  order: Pick<DeliveryOrder, 'seller_name_snapshot' | 'seller_user_id'>,
) {
  return order.seller_name_snapshot != null || order.seller_user_id != null;
}

type LegacyWarehouseRow = Pick<
  WarehouseDeliveryRow,
  'status' | 'handed_over_at' | 'recipient_id'
> & {
  batch?: { workflow_version: number };
};

export function hasLegacyHandover(
  row: LegacyWarehouseRow | null | undefined,
): boolean {
  return (
    row?.batch?.workflow_version === 1 &&
    row.status === 'HANDED_OVER' &&
    Boolean(row.handed_over_at && row.recipient_id)
  );
}

function requiresLegacyHandover(
  order: DeliveryOrder,
  row: LegacyWarehouseRow | null | undefined,
) {
  return isVolunteerSale(order) && !hasLegacyHandover(row);
}

function hasActiveLegacyAttempt(order: DeliveryOrder): boolean {
  return (
    order.order_status !== 'DELIVERY_FAILED' &&
    (order.order_status === 'FULFILLING' ||
      order.shipment?.status === 'IN_TRANSIT')
  );
}

function warehousePhase(
  order: DeliveryOrder,
  row: WarehouseDeliveryRow | null | undefined,
) {
  if (!row) return isVolunteerSale(order) ? ('NOT_BATCHED' as const) : null;
  if (row.bombed_at || order.order_status === 'CANCELLED')
    return 'CANCELLED' as const;
  if (row.customer_handed_over_at || order.order_status === 'FULFILLED')
    return 'DELIVERED' as const;
  if (row.volunteer_handed_over_at || hasLegacyHandover(row))
    return 'AT_VOLUNTEER' as const;
  if (row.status === 'HANDED_OVER') return 'AT_LEADER' as const;
  if (row.status === 'NEEDS_STOCK') return 'NEEDS_STOCK' as const;
  return 'AT_CENTRAL' as const;
}

function deliveryStatus(
  order: DeliveryOrder,
  row: WarehouseDeliveryRow | null | undefined,
): DeliveryStatus {
  if (order.deleted_at || order.order_status === 'CANCELLED' || row?.bombed_at)
    return 'CANCELLED';
  if (
    order.order_status === 'FULFILLED' ||
    order.shipment?.status === 'DELIVERED' ||
    row?.customer_handed_over_at
  )
    return 'DELIVERED';
  if (order.order_status === 'DELIVERY_FAILED') return 'FAILED';
  if (row?.batch?.workflow_version === 2) {
    if (order.shipment?.status === 'FAILED') return 'FAILED';
    const shipment = order.shipment;
    if (!order.team_id || order.team_id !== row.batch.team_id)
      return 'WAITING_HANDOVER';
    if (shipment?.status === 'IN_TRANSIT') return 'IN_TRANSIT';
    const deliveryAction = warehouseDeliveryAction(
      {
        status: row.status ?? '',
        volunteer_id: row.volunteer_id ?? null,
        volunteer_handed_over_at: row.volunteer_handed_over_at ?? null,
        lines: row.lines ?? [],
        customer_handed_over_at: row.customer_handed_over_at ?? null,
        bombed_at: row.bombed_at ?? null,
        order: {
          order_status: order.order_status,
          deleted_at: order.deleted_at ?? null,
          stock_restored_at: order.stock_restored_at ?? null,
          shipment: shipment?.status
            ? {
                status: shipment.status,
                assigned_user_id: shipment.assigned_user_id ?? null,
              }
            : null,
        },
      },
      row.volunteer_id ?? null,
    );
    if (deliveryAction !== 'READY') return 'WAITING_HANDOVER';
    return 'READY';
  }
  if (hasActiveLegacyAttempt(order)) return 'IN_TRANSIT';
  if (order.shipment?.status === 'FAILED') return 'FAILED';
  if (requiresLegacyHandover(order, row))
    return 'WAITING_HANDOVER';
  return order.shipment?.status === 'ASSIGNED' || hasLegacyHandover(row)
    ? 'READY'
    : 'UNASSIGNED';
}

export function describeOrderDelivery(
  order: DeliveryOrder,
  row = order.warehouse_batch_order,
) {
  const status = deliveryStatus(order, row);
  const teamWarehouse = row?.batch?.workflow_version === 2;
  const needsHandover = requiresLegacyHandover(order, row);
  return {
    delivery_status: status,
    warehouse_phase: warehousePhase(order, row),
    warehouse_workflow_version: row?.batch?.workflow_version,
    warehouse_batch_id: row?.batch_id,
    legacy_delivery_blocked:
      teamWarehouse || (needsHandover && !hasActiveLegacyAttempt(order)),
    legacy_completion_blocked:
      !teamWarehouse && needsHandover && status === 'IN_TRANSIT',
  };
}

export async function assertLegacyFulfilment(
  tx: Prisma.TransactionClient,
  orderId: string,
  transition?: { order: DeliveryOrder; allowFailureReport?: boolean },
) {
  const row = await tx.warehouse_batch_orders.findUnique({
    where: { order_id: orderId },
    select: {
      batch: { select: { workflow_version: true } },
      status: true,
      handed_over_at: true,
      recipient_id: true,
    },
  });
  if (row?.batch.workflow_version === 2) throw teamWarehouseConflict();
  if (!transition) return;
  const { order, allowFailureReport } = transition;
  if (order.stock_restored_at) {
    throw new ConflictException(
      'Đơn đã hoàn kho. Hãy kiểm tra lại trạng thái đơn.',
    );
  }
  if (!requiresLegacyHandover(order, row)) return;
  if (allowFailureReport && hasActiveLegacyAttempt(order)) return;
  throw new ConflictException({
    error_code: 'WAREHOUSE_FLOW_REQUIRED',
    message:
      'Chờ trưởng nhóm bàn giao đủ hàng trước khi giao. Hãy theo dõi trong Đơn của tôi.',
  });
}

export function teamWarehouseConflict() {
  return new ConflictException({
    error_code: 'WAREHOUSE_FLOW_REQUIRED',
    message:
      'Đơn đang theo dõi trong kho đội. Hãy thao tác từ màn kho hoặc Đơn của tôi.',
  });
}

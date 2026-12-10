import {
  OrderStatus,
  payment_status,
  Prisma,
  shipment_status,
  warehouse_handover_status as Status,
} from '@prisma/client';
import {
  canRecordDeliveryBeforeHandover,
  unbatchedDeliveryAction,
  warehouseDeliveryAction,
  warehouseDeliveryAttemptBeforeHandover,
  warehouseDispatchStatus,
  warehouseHandoverReconciliationVolunteer,
} from './team-warehouse-delivery-state';
import { paidRefusalPrefix } from './team-warehouse-stock';
import type { WarehousePhase } from './team-warehouse-dto';
import {
  describeOrderDelivery,
  hasLegacyHandover,
  isVolunteerSale,
  type DeliveryStatus,
} from './warehouse-legacy-policy';

export const warehouseVolunteerSelection = {
  seller_user_id: true,
  seller_name_snapshot: true,
  seller: { select: { full_name: true } },
  shipment: {
    select: {
      assigned_user_id: true,
      assigned_name: true,
      assigned_user: { select: { full_name: true, role: true } },
    },
  },
} satisfies Prisma.ordersSelect;

type WarehouseVolunteerOrder = Prisma.ordersGetPayload<{
  select: typeof warehouseVolunteerSelection;
}>;

export const linkedOrder = {
  ...warehouseVolunteerSelection,
  shipment: {
    select: { ...warehouseVolunteerSelection.shipment.select, status: true },
  },
  id: true,
  team_id: true,
  code: true,
  full_name: true,
  order_status: true,
  payment_status: true,
  payment_method: true,
  stock_restored_at: true,
  deleted_at: true,
  grand_total_vnd: true,
  updated_at: true,
  fulfilled_at: true,
  delivery_attempts: true,
  delivery_failed_at: true,
  delivery_failed_reason: true,
  cancelled_at: true,
  cancelled_reason: true,
  payments: {
    where: { status: payment_status.SUCCESS },
    select: { provider_payload: true },
    orderBy: [{ paid_at: 'desc' }, { id: 'asc' }],
    take: 1,
  },
} satisfies Prisma.ordersSelect;

type LinkedOrder = Prisma.ordersGetPayload<{ select: typeof linkedOrder }>;

const phaseState = {
  status: true,
  handed_over_at: true,
  volunteer_handed_over_at: true,
  customer_handed_over_at: true,
  bombed_at: true,
} satisfies Prisma.warehouse_batch_ordersSelect;

export const warehouseBatchScope = {
  id: true,
  name: true,
  created_at: true,
  team_id: true,
  leader_id: true,
  leader_name: true,
} satisfies Prisma.warehouse_batchesSelect;

type WarehouseBatchScope = Prisma.warehouse_batchesGetPayload<{
  select: typeof warehouseBatchScope;
}>;

export const warehouseBatchSummarySelection = {
  ...warehouseBatchScope,
  orders: {
    select: { ...phaseState, order: { select: { order_status: true, shipment: { select: { status: true } } } } },
  },
} satisfies Prisma.warehouse_batchesSelect;

export const warehouseOrderSelection = {
  ...phaseState,
  id: true,
  order_id: true,
  batch_id: true,
  code: true,
  customer_name: true,
  team_name: true,
  recipient_id: true,
  recipient_name: true,
  volunteer_id: true,
  volunteer_name: true,
  payment_status: true,
  batch: { select: { workflow_version: true, team_id: true } },
  order: { select: linkedOrder },
  lines: { orderBy: [{ name: 'asc' }, { variant_id: 'asc' }] },
} satisfies Prisma.warehouse_batch_ordersSelect;

export type SelectedWarehouseOrder = Prisma.warehouse_batch_ordersGetPayload<{
  select: typeof warehouseOrderSelection;
}>;
type PhaseState = Pick<SelectedWarehouseOrder, keyof typeof phaseState> & {
  order: { order_status: OrderStatus; shipment?: { status: shipment_status } | null } | null;
};

export type WarehouseItem = {
  variantId: string;
  name: string;
  sku: string | null;
  quantity: number;
  teamSupply: number;
  centralRemaining: number;
  leaderHeld: number;
  volunteerHeld: number;
  recoverableQty: number;
  recoveredGood: number;
  recoveredDamaged: number;
  customerReceived: number;
};

export function warehouseOrderPhase(row: PhaseState): WarehousePhase {
  if (row.bombed_at || row.order?.order_status === OrderStatus.CANCELLED)
    return 'CANCELLED';
  if (
    row.customer_handed_over_at ||
    row.order?.order_status === OrderStatus.FULFILLED || row.order?.shipment?.status === shipment_status.DELIVERED
  )
    return 'DELIVERED';
  if (row.volunteer_handed_over_at) return 'AT_VOLUNTEER';
  if (row.status === Status.HANDED_OVER) return 'AT_LEADER';
  if (row.status === Status.NEEDS_STOCK) return 'NEEDS_STOCK';
  return 'AT_CENTRAL';
}

const emptyCounts = {
  AT_CENTRAL: 0,
  NEEDS_STOCK: 0,
  AT_LEADER: 0,
  AT_VOLUNTEER: 0,
  DELIVERED: 0,
  CANCELLED: 0,
  NOT_BATCHED: 0,
};

export function summarizeWarehouseBatch(
  batch: WarehouseBatchScope & { orders: PhaseState[] },
  teamName: string | null,
) {
  const counts = { ...emptyCounts };
  for (const row of batch.orders) {
    const phase = warehouseOrderPhase(row);
    counts[phase]++;
    if (phase === 'DELIVERED' && !row.volunteer_handed_over_at) {
      if (row.status === Status.WAITING) counts.AT_CENTRAL++;
      else if (row.status === Status.NEEDS_STOCK) counts.NEEDS_STOCK++;
      else if (row.handed_over_at) counts.AT_LEADER++;
    }
  }
  return {
    id: batch.id,
    name: batch.name,
    createdAt: batch.created_at.toISOString(),
    teamId: batch.team_id,
    teamName,
    leaderId: batch.leader_id,
    leaderName: batch.leader_name,
    totalOrders: batch.orders.length,
    atCentral: counts.AT_CENTRAL + counts.NEEDS_STOCK,
    needsStock: counts.NEEDS_STOCK,
    atLeader: counts.AT_LEADER,
    atVolunteer: counts.AT_VOLUNTEER,
    delivered: counts.DELIVERED,
    cancelled: counts.CANCELLED,
  };
}

export function warehouseVolunteerIdentity(
  order: WarehouseVolunteerOrder | null,
  recipient?: Pick<SelectedWarehouseOrder, 'recipient_id' | 'recipient_name'>,
) {
  const snapshot = {
    id: recipient?.recipient_id ?? null,
    name: recipient?.recipient_name?.trim() || null,
  };
  const shipment = order?.shipment;
  const adminAssignee = shipment?.assigned_user?.role === 'ADMIN';
  const assignedId = adminAssignee
    ? null
    : (shipment?.assigned_user_id ?? null);
  const assignedName = adminAssignee
    ? null
    : shipment?.assigned_name?.trim() ||
      shipment?.assigned_user?.full_name.trim();
  const sellerId = order?.seller_user_id ?? null;
  const sellerName =
    order?.seller_name_snapshot?.trim() || order?.seller?.full_name.trim();

  if (sellerId || sellerName) {
    return {
      id: sellerId,
      name:
        sellerName ||
        (sellerId && sellerId === assignedId ? assignedName : null) ||
        (sellerId && sellerId === snapshot.id ? snapshot.name : null),
    };
  }
  if (assignedId || assignedName) {
    return {
      id: assignedId,
      name:
        assignedName ||
        (assignedId && assignedId === snapshot.id ? snapshot.name : null),
    };
  }
  if (adminAssignee && snapshot.id === shipment?.assigned_user_id) {
    return { id: null, name: null };
  }
  return snapshot;
}

function paymentSource(order: LinkedOrder | null) {
  const payload = order?.payments[0]?.provider_payload;
  if (
    payload &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    payload.source === 'VOLUNTEER_CONFIRMATION'
  ) {
    return 'VOLUNTEER_CONFIRMATION' as const;
  }
  return undefined;
}

function commonOrderView(order: LinkedOrder | null, phase: WarehousePhase) {
  return {
    amountVnd: order?.grand_total_vnd ?? null,
    paymentMethod: order?.payment_method ?? null,
    paymentSource: paymentSource(order),
    phase,
    updatedAt: order?.updated_at.toISOString() ?? null,
    cancelledReason: order?.cancelled_reason ?? null,
    deliveryAttempts: order?.delivery_attempts ?? 0,
    deliveryFailedAt: order?.delivery_failed_at?.toISOString() ?? null,
    deliveryFailedReason: readableDeliveryFailure(order?.delivery_failed_reason),
  };
}

function readableDeliveryFailure(reason: string | null | undefined) {
  if (!reason) return null;
  return reason.startsWith(paidRefusalPrefix)
    ? reason.slice(paidRefusalPrefix.length)
    : reason;
}

function warehouseDeliveryStatus(
  order: LinkedOrder | null,
  phase: WarehousePhase,
  action: 'READY' | 'FAILED' | null,
): DeliveryStatus {
  if (phase === 'CANCELLED' || order?.deleted_at) return 'CANCELLED';
  if (phase === 'DELIVERED' || order?.shipment?.status === shipment_status.DELIVERED) return 'DELIVERED';
  if (order?.order_status === OrderStatus.DELIVERY_FAILED || order?.shipment?.status === shipment_status.FAILED) return 'FAILED';
  if (order?.shipment?.status === shipment_status.IN_TRANSIT) return 'IN_TRANSIT';
  return action === 'READY' ? 'READY' : 'WAITING_HANDOVER';
}

function mayConfirmPayment(
  order: LinkedOrder | null,
  actorId: string | null,
  holderId: string | null,
) {
  return Boolean(
    actorId &&
      order?.payment_status === payment_status.PENDING &&
      order.order_status !== OrderStatus.CANCELLED &&
      order.grand_total_vnd > 0 &&
      !order.stock_restored_at &&
      !order.deleted_at &&
      (order.seller_user_id ?? holderId) === actorId,
  );
}

export function readWarehouseOrder(
  row: SelectedWarehouseOrder,
  actorId: string | null = null,
  escalationReason?: string,
) {
  const { order } = row;
  const phase = warehouseOrderPhase(row);
  const shipment = order?.shipment;
  const suggested = shipment?.status === shipment_status.IN_TRANSIT && shipment.assigned_user_id &&
    shipment.assigned_user?.role !== 'ADMIN'
    ? { id: shipment.assigned_user_id, name: shipment.assigned_user?.full_name ?? shipment.assigned_name }
    : warehouseVolunteerIdentity(order, row);
  const items: WarehouseItem[] = row.lines.map((line) => ({
    variantId: line.variant_id,
    name: line.name,
    sku: line.sku,
    quantity: line.quantity,
    teamSupply: line.team_allocated_qty,
    centralRemaining: line.central_qty,
    leaderHeld: line.leader_qty,
    volunteerHeld: line.volunteer_qty,
    recoverableQty: phase === 'CANCELLED' ? line.volunteer_qty : 0,
    recoveredGood: line.recovered_good_qty,
    recoveredDamaged: line.recovered_damaged_qty,
    customerReceived: line.customer_qty,
  }));
  const hasVolunteerHoldings = items.some((item) => item.volunteerHeld > 0);
  const resolvedPaymentStatus = order?.payment_status ?? row.payment_status;
  const holderAction =
    row.batch?.workflow_version === 2 && row.batch.team_id && row.batch.team_id === order?.team_id
      ? warehouseDeliveryAction(row, row.volunteer_id)
      : null;
  const actorAction = actorId === row.volunteer_id ? holderAction : null;
  const deliveryAttempt = actorAction ?? warehouseDeliveryAttemptBeforeHandover(row, order, actorId);
  const reconcileHandoverVolunteerId = warehouseHandoverReconciliationVolunteer(row);
  const deliveryStatus = warehouseDeliveryStatus(order, phase, holderAction);
  const refusalReason = deliveryStatus === 'FAILED' && phase === 'AT_VOLUNTEER'
    ? escalationReason ?? (order?.delivery_failed_reason?.startsWith(paidRefusalPrefix)
      ? readableDeliveryFailure(order.delivery_failed_reason)
      : null)
    : null;
  return {
    ...commonOrderView(order, phase),
    deliveryStatus,
    dispatchStatus: warehouseDispatchStatus(row),
    id: row.order_id ?? row.id,
    batchId: row.batch_id,
    code: row.code,
    customerName: row.customer_name,
    paymentStatus: resolvedPaymentStatus,
    volunteerId: row.volunteer_id,
    volunteerName: row.volunteer_name,
    suggestedVolunteerId: suggested.id,
    suggestedVolunteerName: suggested.name,
    leaderHandedOverAt: row.handed_over_at?.toISOString() ?? null,
    volunteerHandedOverAt: row.volunteer_handed_over_at?.toISOString() ?? null,
    customerHandedOverAt:
      row.customer_handed_over_at?.toISOString() ??
      order?.fulfilled_at?.toISOString() ??
      null,
    bombedAt: row.bombed_at?.toISOString() ?? null,
    canConfirmPayment: mayConfirmPayment(order, actorId, row.volunteer_id),
    canDeliver: actorAction === 'READY',
    canRecordDeliveryBeforeHandover: canRecordDeliveryBeforeHandover(order, actorId, row),
    deliveryHandoverPending: phase === 'DELIVERED'
      && order?.shipment?.status === shipment_status.DELIVERED
      && !row.volunteer_handed_over_at
      && items.some(item => item.customerReceived < item.quantity),
    reconcileHandoverVolunteerId,
    reconcileHandoverVolunteerName: reconcileHandoverVolunteerId
      ? order?.shipment?.assigned_user?.full_name ?? order?.shipment?.assigned_name ?? null
      : null,
    canReportDeliveryFailure: deliveryAttempt === 'READY',
    canRetryDelivery: deliveryAttempt === 'FAILED',
    canReportPaidRefusal: resolvedPaymentStatus === payment_status.SUCCESS
      && holderAction !== null
      && refusalReason === null,
    canCancelBomb: Boolean(
      order &&
        !order.stock_restored_at &&
      !order.deleted_at &&
        phase !== 'CANCELLED' &&
        phase !== 'DELIVERED' &&
        resolvedPaymentStatus === payment_status.PENDING,
    ),
    refusalReason,
    canRecover: phase === 'CANCELLED' && hasVolunteerHoldings,
    items,
  };
}

export function readUnbatchedOrder(
  order: LinkedOrder,
  legacyRecipient: { id: string | null; name: string | null } | null,
  items: WarehouseItem[],
  actorId: string,
  warehouseRow?: Parameters<typeof describeOrderDelivery>[1],
) {
  const progress = describeOrderDelivery(order, warehouseRow);
  const attemptAction = warehouseRow
    ? null
    : unbatchedDeliveryAction(order, actorId);
  const phase =
    order.order_status === OrderStatus.CANCELLED
      ? 'CANCELLED'
      : order.order_status === OrderStatus.FULFILLED
        ? 'DELIVERED'
        : progress.warehouse_phase ?? 'NOT_BATCHED';
  const suggested = warehouseVolunteerIdentity(order);
  const deliveredVolunteerId = order.shipment?.assigned_user_id;
  const hasMatchingLegacyHandover =
    warehouseRow?.recipient_id === deliveredVolunteerId &&
    hasLegacyHandover(warehouseRow);
  return {
    ...commonOrderView(order, phase),
    deliveryStatus: attemptAction === 'FAILED' ? 'FAILED' : progress.delivery_status,
    id: order.id,
    batchId: null,
    code: order.code,
    customerName: order.full_name,
    paymentStatus: order.payment_status,
    volunteerId: legacyRecipient?.id ?? null,
    volunteerName: legacyRecipient?.name ?? null,
    suggestedVolunteerId: suggested.id,
    suggestedVolunteerName: suggested.name,
    leaderHandedOverAt: null,
    volunteerHandedOverAt: null,
    customerHandedOverAt: order.fulfilled_at?.toISOString() ?? null,
    bombedAt: null,
    canConfirmPayment: mayConfirmPayment(
      order,
      actorId,
      legacyRecipient?.id ?? null,
    ),
    canDeliver: false,
    canRecordDeliveryBeforeHandover: attemptAction === 'READY',
    deliveryHandoverPending:
      phase === 'DELIVERED' &&
      Boolean(deliveredVolunteerId) &&
      order.shipment?.status === shipment_status.DELIVERED &&
      isVolunteerSale(order) &&
      !hasMatchingLegacyHandover,
    canReportDeliveryFailure: attemptAction === 'READY',
    canRetryDelivery: attemptAction === 'FAILED',
    canReportPaidRefusal: false,
    canCancelBomb: false,
    canRecover: false,
    items,
  };
}

type PickListSource = Pick<
  WarehouseItem,
  'variantId' | 'name' | 'sku' | 'quantity' | 'teamSupply' | 'centralRemaining'
>;

export function aggregateWarehousePickList(
  orders: { phase: WarehousePhase; leaderHandedOverAt?: string | null; items: (PickListSource & { customerReceived?: number })[] }[],
) {
  const byVariant = new Map<
    string,
    PickListSource & { centralRequired: number }
  >();
  for (const order of orders) {
    if (order.phase === 'CANCELLED') continue;
    for (const item of order.items) {
      const current = byVariant.get(item.variantId);
      const alreadyAccounted = order.leaderHandedOverAt === null ? item.customerReceived ?? 0 : 0;
      byVariant.set(item.variantId, {
        variantId: item.variantId,
        name: item.name,
        sku: item.sku,
        quantity: (current?.quantity ?? 0) + item.quantity,
        teamSupply: (current?.teamSupply ?? 0) + item.teamSupply,
        centralRequired:
          (current?.centralRequired ?? 0) + item.quantity - item.teamSupply - alreadyAccounted,
        centralRemaining:
          (current?.centralRemaining ?? 0) + item.centralRemaining,
      });
    }
  }
  return [...byVariant.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name, 'vi') ||
      a.variantId.localeCompare(b.variantId),
  );
}

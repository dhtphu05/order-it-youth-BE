import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  WarehouseAllCandidatesDto,
  WarehouseCandidateFiltersDto,
} from './team-warehouse-dto';
import { isCompletedWarehouseOrder, isCompletedVolunteerShipment } from './team-warehouse-delivery-state';
import {
  allocationForLine,
  auditWarehouse,
  lockMember,
  lockSupplyTeam,
  lockTeamStock,
  lockWarehouseOrders,
  registerWarehouseRequest,
  releaseCentralStock,
} from './team-warehouse-stock';
import {
  collectVariantIds,
  expandOrderItems,
  resolveVariantPickLines,
} from './warehouse-pick-list';

type WarehouseBatchInput = {
  name: string;
  teamId: string;
  leaderId: string;
};

export type CreateTeamWarehouseBatch = WarehouseBatchInput & {
  orderIds?: string[];
  selection?: WarehouseAllCandidatesDto;
};

type BatchDelivery = Parameters<typeof isCompletedVolunteerShipment>[0] & { code: string; team_id: string | null };

export async function accountedBatchOrderCodes(tx: Prisma.TransactionClient, orders: BatchDelivery[]) {
  const completed = orders.filter(isCompletedWarehouseOrder);
  const assignedMembers = new Map(completed.flatMap(order => {
    const userId = order.shipment?.assigned_user_id;
    return order.team_id && userId && isCompletedVolunteerShipment(order)
      ? [[`${order.team_id}:${userId}`, { team_id: order.team_id, user_id: userId }] as const] : [];
  }));
  const memberships = assignedMembers.size ? await tx.team_members.findMany({
    where: { OR: [...assignedMembers.values()], role: { in: ['STAFF', 'MANAGER'] }, user: { role: 'STAFF' } },
    select: { team_id: true, user_id: true },
  }) : [];
  const members = new Set(memberships.map(({ team_id, user_id }) => `${team_id}:${user_id}`));
  return new Set(completed.filter(order => !isCompletedVolunteerShipment(order) ||
    !members.has(`${order.team_id}:${order.shipment?.assigned_user_id}`),
  ).map(order => order.code));
}

function selectionChanged() {
  return new ConflictException({
    error_code: 'WAREHOUSE_CANDIDATES_CHANGED',
    message: 'Danh sách đơn đã thay đổi. Hãy tải lại và chọn đơn để chốt đợt.',
  });
}

export function teamWarehouseCandidate(
  teamId: string | string[],
): Prisma.ordersWhereInput {
  return {
    team_id: typeof teamId === 'string' ? teamId : { in: teamId },
    deleted_at: null,
    order_status: { not: 'CANCELLED' },
    stock_restored_at: null,
    payment_status: { in: ['PENDING', 'SUCCESS'] },
    OR: [
      { warehouse_batch_order: null },
      {
        warehouse_batch_order: {
          status: { in: ['WAITING', 'NEEDS_STOCK'] },
          bombed_at: null,
          batch: { workflow_version: 1 },
        },
      },
    ],
  };
}

export function searchWarehouseOrders(q?: string): Prisma.ordersWhereInput {
  if (!q) return {};
  const match = { contains: q, mode: Prisma.QueryMode.insensitive };
  return {
    OR: [
      { code: match },
      { full_name: match },
      { seller_name_snapshot: match },
      { seller: { full_name: match } },
      { shipment: { assigned_name: match } },
      { shipment: { assigned_user: { full_name: match } } },
    ],
  };
}

export function warehouseOrderCreatedAtFilter({
  from,
  to,
}: Pick<WarehouseCandidateFiltersDto, 'from' | 'to'>) {
  const start = from ? Date.parse(from) : undefined;
  const end = to ? Date.parse(to) : undefined;
  if (Number.isNaN(start) || Number.isNaN(end)) {
    throw new BadRequestException('Ngày tạo đơn không hợp lệ.');
  }
  if (start !== undefined && end !== undefined && start > end) {
    throw new BadRequestException(
      'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.',
    );
  }

  if (start === undefined && end === undefined) return undefined;
  return {
    gte: start === undefined ? undefined : new Date(start),
    // Include the whole final millisecond when PostgreSQL retains microseconds.
    lt: end === undefined ? undefined : new Date(end + 1),
  };
}

export function warehouseCandidateWhere(
  teamId: string,
  { q, paymentStatus, volunteerId, from, to }: WarehouseCandidateFiltersDto,
): Prisma.ordersWhereInput {
  const createdAt = warehouseOrderCreatedAtFilter({ from, to });
  const conditions = [teamWarehouseCandidate(teamId), searchWarehouseOrders(q)];
  if (paymentStatus) conditions.push({ payment_status: paymentStatus });
  if (createdAt) conditions.push({ created_at: createdAt });
  if (volunteerId) {
    conditions.push({
      OR: [
        { seller_user_id: volunteerId },
        {
          seller_user_id: null,
          OR: [{ seller_name_snapshot: null }, { seller_name_snapshot: '' }],
          shipment: {
            assigned_user_id: volunteerId,
            assigned_user: { role: { not: 'ADMIN' } },
          },
        },
      ],
    });
  }
  return { AND: conditions };
}

async function resolveSelection(
  tx: Prisma.TransactionClient,
  where: Prisma.ordersWhereInput,
  { excludedOrderIds, expectedCount }: WarehouseAllCandidatesDto,
) {
  const excluded = new Set(excludedOrderIds.map((id) => id.toLowerCase()));
  const matches = await tx.orders.findMany({ where, select: { id: true } });
  const ids = matches.map(({ id }) => id).filter((id) => !excluded.has(id));
  if (ids.length !== expectedCount) throw selectionChanged();
  return ids;
}

export async function createTeamWarehouseBatch(
  tx: Prisma.TransactionClient,
  actorId: string,
  {
    name,
    teamId,
    leaderId,
    orderIds: explicitIds,
    selection,
  }: CreateTeamWarehouseBatch,
) {
  const filters = selection?.filters ?? {};
  const where = warehouseCandidateWhere(teamId, filters);
  const batchId = selection?.requestId.toLowerCase();
  if (selection && batchId) {
    const lockKey = `warehouse-batch-request:${batchId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    const isNew = await registerWarehouseRequest(
      tx,
      'warehouse-batch-create',
      batchId,
      {
        actorId,
        name,
        teamId,
        leaderId,
        filters: {
          q: filters.q ?? null,
          paymentStatus: filters.paymentStatus ?? null,
          volunteerId: filters.volunteerId ?? null,
          from: filters.from ?? null,
          to: filters.to ?? null,
        },
        excludedOrderIds: [...selection.excludedOrderIds].sort(),
        expectedCount: selection.expectedCount,
      },
    );
    if (!isNew) return { id: batchId };
  }

  const orderIds = selection
    ? await resolveSelection(tx, where, selection)
    : explicitIds;
  if (!orderIds?.length) {
    throw new BadRequestException('Chọn ít nhất một đơn để chốt đợt.');
  }
  await lockWarehouseOrders(tx, orderIds);
  await lockSupplyTeam(tx, teamId);
  const leader = await lockMember(tx, teamId, leaderId, true);
  const orders = await tx.orders.findMany({
    where: { ...where, id: { in: orderIds } },
    include: { items: true, shipment: true, warehouse_batch_order: true },
    orderBy: { id: 'asc' },
  });
  if (orders.length !== orderIds.length) {
    if (!selection) {
      const previousBatch = await findMatchingBatch(tx, actorId, {
        name,
        teamId,
        leaderId,
        orderIds,
      });
      if (previousBatch) return { id: previousBatch.id };
    }
    throw selectionChanged();
  }

  const unbatchedCodes = orders.filter(order => !order.warehouse_batch_order).map(order => order.code);
  if (unbatchedCodes.length) {
    const [planned] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM warehouse_supply_plans
      WHERE team_id = ${teamId}::uuid
        AND (snapshot -> 'orderCodes') ?| ARRAY(
          SELECT jsonb_array_elements_text(${JSON.stringify(unbatchedCodes)}::jsonb)
        )
      LIMIT 1
    `;
    if (planned) {
      throw new ConflictException(
        'Có đơn đã tính trong phiếu lấy hàng theo mốc giờ. Tiếp tục bàn giao theo số món của đội.',
      );
    }
  }

  const owner = { team_id: teamId, leader_id: leaderId };
  await lockTeamStock(tx, owner);
  const variantIds = collectVariantIds(orders.flatMap((order) => order.items));
  const variants = await tx.product_variants.findMany({
    where: { id: { in: variantIds } },
    include: { product: { select: { name: true } } },
  });
  const catalog = new Map(
    variants.map((variant) => [
      variant.id,
      {
        name: [variant.product.name, variant.option1, variant.option2]
          .filter(Boolean)
          .join(' '),
        sku: variant.sku,
      },
    ]),
  );
  const stock = await tx.warehouse_team_stock.findMany({
    where: { ...owner, variant_id: { in: variantIds }, good_qty: { gt: 0 } },
  });
  const available = new Map(stock.map((row) => [row.variant_id, row.good_qty]));
  const allocated = new Map<string, number>();
  const accounted = await accountedBatchOrderCodes(tx, orders);
  const now = new Date();
  const batch = await tx.warehouse_batches.create({
    data: {
      id: batchId,
      name,
      created_by_user_id: actorId,
      workflow_version: 2,
      ...owner,
      leader_name: leader.full_name,
    },
  });

  const batchOrders: Prisma.warehouse_batch_ordersCreateManyInput[] = [];
  const batchLines: Prisma.warehouse_order_linesCreateManyInput[] = [];
  const legacyIds: string[] = [];
  for (const order of orders) {
    const items = expandOrderItems(order.items, catalog);
    if (!items.length)
      throw new ConflictException(`Đơn ${order.code} không có món để soạn.`);
    const pickLines = resolveVariantPickLines(items, catalog);
    if (!pickLines) {
      throw new ConflictException(
        `Đơn ${order.code} có món chưa xác định được SKU và số lượng.`,
      );
    }
    const completed = isCompletedWarehouseOrder(order);
    // A completed order with no eligible TNV to reconcile contributes to totals without reserving more stock.
    const alreadyAccounted = accounted.has(order.code);
    const lines = pickLines.map((line) => {
      if (alreadyAccounted) return { ...line, customer_qty: line.quantity, central_qty: 0 };
      const current = available.get(line.variant_id) ?? 0;
      const allocation = allocationForLine(line.quantity, current);
      const used = allocation.team_allocated_qty;
      available.set(line.variant_id, current - used);
      allocated.set(
        line.variant_id,
        (allocated.get(line.variant_id) ?? 0) + used,
      );
      return { ...line, ...allocation };
    });
    const legacy = order.warehouse_batch_order;
    if (legacy) legacyIds.push(legacy.id);
    const suppliedByTeam = lines.every((line) => line.central_qty === 0);
    const rowId = randomUUID();
    batchOrders.push({
      id: rowId,
      batch_id: batch.id,
      order_id: order.id,
      code: order.code,
      customer_name: order.full_name,
      team_name: leader.team_name,
      recipient_id: order.shipment?.status === 'IN_TRANSIT'
        ? order.shipment.assigned_user_id
        : order.seller_user_id ?? order.shipment?.assigned_user_id,
      recipient_name:
        order.seller_name_snapshot || order.shipment?.assigned_name,
      payment_status: order.payment_status,
      items,
      status: suppliedByTeam
        ? 'HANDED_OVER'
        : legacy?.status === 'NEEDS_STOCK'
          ? 'NEEDS_STOCK'
          : 'WAITING',
      handed_over_at: suppliedByTeam && !alreadyAccounted ? now : null,
      customer_handed_over_at: completed ? order.shipment?.delivered_at ?? order.fulfilled_at : null,
    });
    batchLines.push(...lines.map((line) => ({ ...line, row_id: rowId })));
  }

  if (legacyIds.length) {
    await tx.warehouse_batch_orders.updateMany({
      where: { id: { in: legacyIds } },
      data: { order_id: null, legacy_moved_to_batch_id: batch.id },
    });
  }
  await tx.warehouse_batch_orders.createMany({ data: batchOrders });
  await tx.warehouse_order_lines.createMany({ data: batchLines });

  for (const [variantId, quantity] of allocated) {
    if (!quantity) continue;
    await tx.warehouse_team_stock.update({
      where: {
        team_id_leader_id_variant_id: { ...owner, variant_id: variantId },
      },
      data: { good_qty: { decrement: quantity } },
    });
  }
  await releaseCentralStock(
    tx,
    allocated,
    `Hàng dư đội thay thế một phần đợt ${batch.id}`,
  );
  await auditWarehouse(
    tx,
    actorId,
    'TEAM_WAREHOUSE_BATCH_CREATED',
    batch.id,
    {
      team_id: teamId,
      leader_id: leaderId,
      order_ids: orderIds,
      allocated: Object.fromEntries(allocated),
    },
    'WAREHOUSE_BATCH',
  );
  return { id: batch.id };
}

async function findMatchingBatch(
  tx: Prisma.TransactionClient,
  actorId: string,
  {
    name,
    teamId,
    leaderId,
    orderIds,
  }: WarehouseBatchInput & { orderIds: string[] },
) {
  const match = await tx.warehouse_batches.findFirst({
    where: {
      workflow_version: 2,
      name,
      team_id: teamId,
      leader_id: leaderId,
      created_by_user_id: actorId,
      orders: {
        every: { order_id: { in: orderIds } },
        some: { order_id: { in: orderIds } },
      },
    },
    select: { id: true, _count: { select: { orders: true } } },
  });
  return match?._count.orders === orderIds.length ? match : null;
}

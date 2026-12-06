import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  allocationForLine,
  auditWarehouse,
  lockMember,
  lockTeamStock,
  lockWarehouseOrders,
  releaseCentralStock,
} from './team-warehouse-stock';
import {
  collectVariantIds,
  expandOrderItems,
  resolveVariantPickLines,
} from './warehouse-pick-list';

export type CreateTeamWarehouseBatch = {
  name: string;
  teamId: string;
  leaderId: string;
  orderIds: string[];
};

export function teamWarehouseCandidate(
  teamId: string | string[],
): Prisma.ordersWhereInput {
  return {
    team_id: typeof teamId === 'string' ? teamId : { in: teamId },
    deleted_at: null,
    order_status: { notIn: ['CANCELLED', 'FULFILLED'] },
    stock_restored_at: null,
    payment_status: { in: ['PENDING', 'SUCCESS'] },
    AND: [
      {
        NOT: {
          order_status: 'FULFILLING',
          OR: [
            { seller_name_snapshot: { not: null } },
            { seller_user_id: { not: null } },
          ],
        },
      },
      {
        OR: [
          { shipment: null },
          { shipment: { status: { notIn: ['IN_TRANSIT', 'DELIVERED'] } } },
          {
            // Older admin failure handling left these shipments in transit.
            order_status: 'DELIVERY_FAILED',
            shipment: { status: 'IN_TRANSIT' },
            OR: [
              { seller_name_snapshot: { not: null } },
              { seller_user_id: { not: null } },
            ],
          },
        ],
      },
      {
        OR: [
          { warehouse_batch_order: null },
          {
            warehouse_batch_order: {
              status: { in: ['WAITING', 'NEEDS_STOCK'] },
              batch: { workflow_version: 1 },
            },
          },
        ],
      },
    ],
  };
}

export async function createTeamWarehouseBatch(
  tx: Prisma.TransactionClient,
  actorId: string,
  { name, teamId, leaderId, orderIds }: CreateTeamWarehouseBatch,
) {
  await lockWarehouseOrders(tx, orderIds);
  const leader = await lockMember(tx, teamId, leaderId, true);
  const orders = await tx.orders.findMany({
    where: { id: { in: orderIds }, ...teamWarehouseCandidate(teamId) },
    include: { items: true, shipment: true, warehouse_batch_order: true },
    orderBy: { id: 'asc' },
  });
  if (orders.length !== orderIds.length) {
    const previousBatch = await findMatchingBatch(tx, actorId, {
      name,
      teamId,
      leaderId,
      orderIds,
    });
    if (previousBatch) return { id: previousBatch.id };
    throw new ConflictException(
      'Danh sách đơn đã thay đổi. Hãy tải lại và kiểm tra đơn thuộc đội.',
    );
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
  const now = new Date();
  const batch = await tx.warehouse_batches.create({
    data: {
      name,
      created_by_user_id: actorId,
      workflow_version: 2,
      ...owner,
      leader_name: leader.full_name,
    },
  });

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
    const lines = pickLines.map((line) => {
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
    if (legacy) {
      await tx.warehouse_batch_orders.update({
        where: { id: legacy.id },
        data: { order_id: null, legacy_moved_to_batch_id: batch.id },
      });
    }
    const suppliedByTeam = lines.every((line) => line.central_qty === 0);
    await tx.warehouse_batch_orders.create({
      data: {
        batch_id: batch.id,
        order_id: order.id,
        code: order.code,
        customer_name: order.full_name,
        team_name: leader.team_name,
        recipient_id: order.seller_user_id ?? order.shipment?.assigned_user_id,
        recipient_name:
          order.seller_name_snapshot || order.shipment?.assigned_name,
        payment_status: order.payment_status,
        items,
        status: suppliedByTeam
          ? 'HANDED_OVER'
          : legacy?.status === 'NEEDS_STOCK'
            ? 'NEEDS_STOCK'
            : 'WAITING',
        handed_over_at: suppliedByTeam ? now : null,
        lines: { createMany: { data: lines } },
      },
    });
  }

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
  { name, teamId, leaderId, orderIds }: CreateTeamWarehouseBatch,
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

import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  warehouse_handover_status as Status,
} from '@prisma/client';
import type { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { PrismaService } from '../../prisma/prisma.service';
import type { WarehouseCandidatesQueryDto } from './warehouse.dto';
import { combinePickItems, type PickItem } from './warehouse-pick-list';

const closedOrderStatuses: OrderStatus[] = [
  OrderStatus.CANCELLED,
  OrderStatus.FULFILLED,
];
const candidateFilter: Prisma.ordersWhereInput = {
  order_status: { notIn: closedOrderStatuses },
  warehouse_batch_order: { is: null },
};
const orderIdentity = {
  id: true,
  code: true,
  full_name: true,
  created_at: true,
  payment_status: true,
  payment_method: true,
  seller_user_id: true,
  seller_name_snapshot: true,
  seller_team_name_snapshot: true,
  seller: { select: { full_name: true } },
  team: { select: { name: true } },
  shipment: {
    select: {
      assigned_user_id: true,
      assigned_name: true,
      assigned_user: { select: { full_name: true } },
    },
  },
} satisfies Prisma.ordersSelect;
type OrderIdentity = Prisma.ordersGetPayload<{ select: typeof orderIdentity }>;
type BatchRow = Prisma.warehouse_batch_ordersGetPayload<{
  include: {
    order: {
      select: { order_status: true; payment_status: true; payment_method: true };
    };
  };
}>;
const orderStatus = {
  order: {
    select: { order_status: true, payment_status: true, payment_method: true },
  },
} satisfies Prisma.warehouse_batch_ordersInclude;

function orderSnapshot(order: OrderIdentity) {
  const sellerName =
    order.seller_name_snapshot?.trim() || order.seller?.full_name.trim();
  const isSeller = Boolean(order.seller_user_id || sellerName);
  return {
    code: order.code,
    customer_name: order.full_name,
    team_name: order.team?.name ?? order.seller_team_name_snapshot,
    recipient_id: isSeller
      ? order.seller_user_id
      : (order.shipment?.assigned_user_id ?? null),
    recipient_name: isSeller
      ? sellerName || null
      : order.shipment?.assigned_name?.trim() ||
        order.shipment?.assigned_user?.full_name.trim() ||
        null,
    payment_status: order.payment_status,
  };
}

function unavailable(row: BatchRow) {
  return !row.order || closedOrderStatuses.includes(row.order.order_status);
}

@Injectable()
export class WarehouseService {
  constructor(private readonly prisma: PrismaService) {}

  async candidates({ page, limit, q }: WarehouseCandidatesQueryDto) {
    const match = q
      ? { contains: q, mode: Prisma.QueryMode.insensitive }
      : null;
    const where: Prisma.ordersWhereInput = {
      ...candidateFilter,
      ...(match && {
        OR: [
          { code: match },
          { full_name: match },
          { seller_name_snapshot: match },
          { shipment: { assigned_name: match } },
          { team: { name: match } },
        ],
      }),
    };
    const [total, rows] = await Promise.all([
      this.prisma.orders.count({ where }),
      this.prisma.orders.findMany({
        where,
        select: orderIdentity,
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      data: rows.map((order) => ({
        id: order.id,
        created_at: order.created_at.toISOString(),
        ...orderSnapshot(order),
        paymentMethod: order.payment_method,
      })),
      total,
      page,
      limit,
    };
  }

  async batches({ page, limit }: PaginationQueryDto) {
    const [total, rows] = await Promise.all([
      this.prisma.warehouse_batches.count({ where: { workflow_version: 1 } }),
      this.prisma.warehouse_batches.findMany({
        where: { workflow_version: 1 },
        select: { id: true, name: true, created_at: true },
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const counts = await this.prisma.warehouse_batch_orders.groupBy({
      by: ['batch_id', 'status'],
      where: { batch_id: { in: rows.map((row) => row.id) } },
      _count: { _all: true },
    });
    const byBatch = new Map<string, Record<Status, number>>();
    for (const count of counts) {
      const group = byBatch.get(count.batch_id) ?? {
        WAITING: 0,
        NEEDS_STOCK: 0,
        HANDED_OVER: 0,
      };
      group[count.status] = count._count._all;
      byBatch.set(count.batch_id, group);
    }
    return {
      data: rows.map((row) => {
        const group = byBatch.get(row.id);
        return {
          ...row,
          created_at: row.created_at.toISOString(),
          total_orders: group
            ? group.WAITING + group.NEEDS_STOCK + group.HANDED_OVER
            : 0,
          handed_over: group?.HANDED_OVER ?? 0,
          needs_stock: group?.NEEDS_STOCK ?? 0,
        };
      }),
      total,
      page,
      limit,
    };
  }

  async batch(id: string) {
    const batch = await this.prisma.warehouse_batches.findUnique({
      where: { id, workflow_version: 1 },
      include: {
        orders: {
          include: orderStatus,
          orderBy: [
            { team_name: 'asc' },
            { recipient_name: 'asc' },
            { code: 'asc' },
          ],
        },
      },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy đợt gom đơn.');

    const orders = batch.orders.map((row) => ({
      id: row.id,
      code: row.code,
      customer_name: row.customer_name,
      team_name: row.team_name,
      recipient_id: row.recipient_id,
      recipient_name: row.recipient_name,
      payment_status: row.order?.payment_status ?? row.payment_status,
      paymentMethod: row.order?.payment_method ?? null,
      status: row.status,
      handed_over_at: row.handed_over_at?.toISOString() ?? null,
      handed_over_by: row.handed_over_by,
      items: row.items as PickItem[],
      unavailable: unavailable(row),
      moved_to_batch_id: row.legacy_moved_to_batch_id,
    }));
    return {
      id: batch.id,
      name: batch.name,
      created_at: batch.created_at.toISOString(),
      total_orders: orders.length,
      handed_over: orders.filter((row) => row.status === Status.HANDED_OVER)
        .length,
      needs_stock: orders.filter((row) => row.status === Status.NEEDS_STOCK)
        .length,
      pick_list: combinePickItems(orders.flatMap((row) => row.items)),
      orders,
    };
  }

}

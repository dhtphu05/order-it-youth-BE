import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  warehouse_handover_status as Status,
} from '@prisma/client';
import type { AuthenticatedUser } from '../../auth/authenticated-user';
import type { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { PrismaService } from '../../prisma/prisma.service';
import type {
  CreateWarehouseBatchDto,
  UpdateWarehouseOrdersDto,
  WarehouseCandidatesQueryDto,
} from './warehouse.dto';
import {
  collectVariantIds,
  combinePickItems,
  expandOrderItems,
  type PickItem,
} from './warehouse-pick-list';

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
type WarehouseActor = Pick<AuthenticatedUser, 'id' | 'full_name'>;
type BatchRow = Prisma.warehouse_batch_ordersGetPayload<{
  include: { order: { select: { order_status: true; payment_status: true } } };
}>;
const orderStatus = {
  order: { select: { order_status: true, payment_status: true } },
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

const validChanges: Record<Status, Status[]> = {
  WAITING: [Status.NEEDS_STOCK],
  NEEDS_STOCK: [Status.WAITING],
  HANDED_OVER: [Status.WAITING],
};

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
      })),
      total,
      page,
      limit,
    };
  }

  async batches({ page, limit }: PaginationQueryDto) {
    const [total, rows] = await Promise.all([
      this.prisma.warehouse_batches.count(),
      this.prisma.warehouse_batches.findMany({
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
      where: { id },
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
      status: row.status,
      handed_over_at: row.handed_over_at?.toISOString() ?? null,
      handed_over_by: row.handed_over_by,
      items: row.items as PickItem[],
      unavailable: unavailable(row),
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

  async create(input: CreateWarehouseBatchDto, actor: WarehouseActor) {
    const batch = await this.prisma.$transaction(async (tx) => {
      await this.lockOrders(tx, input.orderIds);
      const orders = await tx.orders.findMany({
        where: { ...candidateFilter, id: { in: input.orderIds } },
        select: {
          ...orderIdentity,
          items: {
            select: {
              variant_id: true,
              combo_id: true,
              component_snapshot: true,
              quantity: true,
              title_snapshot: true,
            },
          },
        },
      });
      if (orders.length !== input.orderIds.length) {
        throw new ConflictException(
          'Có đơn đã thuộc đợt khác, đã hoàn tất hoặc đã hủy. Hãy tải lại danh sách.',
        );
      }
      const variantIds = collectVariantIds(
        orders.flatMap((order) => order.items),
      );
      const variants = await tx.product_variants.findMany({
        where: { id: { in: variantIds } },
        select: {
          id: true,
          sku: true,
          option1: true,
          option2: true,
          product: { select: { name: true } },
        },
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
      return tx.warehouse_batches.create({
        data: {
          name: input.name,
          created_by_user_id: actor.id,
          orders: {
            create: orders.map((order) => ({
              ...orderSnapshot(order),
              order_id: order.id,
              items: expandOrderItems(order.items, catalog),
            })),
          },
        },
        select: { id: true },
      });
    });
    return this.batch(batch.id);
  }

  async updateOrders(
    id: string,
    input: UpdateWarehouseOrdersDto,
    actor: WarehouseActor,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const where = { batch_id: id, id: { in: input.rowIds } };
      const selected = await tx.warehouse_batch_orders.findMany({
        where,
        select: { order_id: true },
      });
      if (selected.length !== input.rowIds.length) {
        throw new NotFoundException('Có đơn không thuộc đợt gom này.');
      }
      await this.lockOrders(
        tx,
        selected.flatMap((row) => (row.order_id ? [row.order_id] : [])),
      );
      const rows = await tx.warehouse_batch_orders.findMany({
        where,
        include: orderStatus,
      });
      const changed = rows.filter((row) => row.status !== input.status);
      if (changed.length === 0) return;
      if (
        changed.some(
          (row) =>
            unavailable(row) ||
            !validChanges[input.status].includes(row.status),
        )
      ) {
        throw new ConflictException(
          'Trạng thái đơn đã thay đổi. Hãy tải lại và kiểm tra các đơn cần bổ sung.',
        );
      }

      const data: Prisma.warehouse_batch_ordersUpdateManyMutationInput = {
        status: input.status,
      };
      if (input.status === Status.HANDED_OVER) {
        const recipient = rows[0];
        if (
          rows.length > 1 &&
          (!recipient.recipient_id ||
            rows.some(
              (row) =>
                row.recipient_id !== recipient.recipient_id ||
                !row.recipient_name,
            ))
        ) {
          throw new ConflictException(
            'Chỉ bàn giao cùng lúc các đơn của một TNV.',
          );
        }
        if (!recipient.recipient_name) {
          if (!input.recipientName)
            throw new ConflictException('Hãy nhập tên TNV nhận hàng.');
          data.recipient_name = input.recipientName;
        }
        data.handed_over_at = new Date();
        data.handed_over_by_user_id = actor.id;
        data.handed_over_by = actor.full_name;
      }
      await tx.warehouse_batch_orders.updateMany({
        where: { batch_id: id, id: { in: changed.map((row) => row.id) } },
        data,
      });
    });
    return this.batch(id);
  }

  private async lockOrders(tx: Prisma.TransactionClient, orderIds: string[]) {
    if (!orderIds.length) return;
    const ids = Prisma.join(orderIds.map((id) => Prisma.sql`${id}::uuid`));
    await tx.$queryRaw`
      SELECT id FROM orders WHERE id IN (${ids}) ORDER BY id FOR UPDATE
    `;
  }
}

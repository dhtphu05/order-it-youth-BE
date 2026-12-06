import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  OrderPreparationFiltersDto,
  OrderPreparationItemDto,
  OrderPreparationOrdersQueryDto,
  OrderPreparationSummaryDto,
} from './order-preparation.dto';
import { TeamWarehouseReadService } from './team-warehouse-read.service';
import { warehouseVariantName } from './team-warehouse-read-stock';
import {
  collectVariantIds,
  combinePickItems,
  expandOrderItems,
  type PickItem,
} from './warehouse-pick-list';

const orderSelection = {
  id: true,
  code: true,
  full_name: true,
  seller_name_snapshot: true,
  seller: { select: { full_name: true } },
  created_by: { select: { full_name: true } },
  created_at: true,
  order_status: true,
  payment_status: true,
  payment_method: true,
  grand_total_vnd: true,
  warehouse_batch_order: { select: { id: true } },
  items: {
    select: {
      variant_id: true,
      combo_id: true,
      title_snapshot: true,
      quantity: true,
      component_snapshot: true,
    },
  },
} satisfies Prisma.ordersSelect;
type SelectedOrder = Prisma.ordersGetPayload<{ select: typeof orderSelection }>;

function itemView(item: PickItem): OrderPreparationItemDto {
  return {
    ...item,
    variantId: item.key.startsWith('variant:') ? item.key.slice(8) : null,
    isUnresolvedCombo: item.key.startsWith('combo:'),
  };
}

function orderWhere(
  teamId: string,
  filters: OrderPreparationFiltersDto,
): Prisma.ordersWhereInput {
  if (
    filters.from &&
    filters.to &&
    Date.parse(filters.from) > Date.parse(filters.to)
  ) {
    throw new BadRequestException(
      'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.',
    );
  }
  const conditions: Prisma.ordersWhereInput[] = [];
  if (filters.q) {
    const match = { contains: filters.q, mode: Prisma.QueryMode.insensitive };
    conditions.push({
      OR: [
        { code: match },
        { full_name: match },
        { phone: match },
        { seller_name_snapshot: match },
      ],
    });
  }
  if (filters.volunteerId)
    conditions.push({
      OR: [
        { seller_user_id: filters.volunteerId },
        { seller_user_id: null, created_by_user_id: filters.volunteerId },
      ],
    });
  if (filters.orderStatus)
    conditions.push({ order_status: filters.orderStatus });
  if (filters.paymentStatus)
    conditions.push({ payment_status: filters.paymentStatus });
  if (filters.paymentMethod)
    conditions.push({
      payment_method:
        filters.paymentMethod === 'CASH'
          ? 'CASH'
          : { in: ['VIETQR', 'MANUAL_TRANSFER'] },
    });
  if (filters.from || filters.to)
    conditions.push({
      created_at: {
        ...(filters.from ? { gte: new Date(filters.from) } : {}),
        ...(filters.to ? { lte: new Date(filters.to) } : {}),
      },
    });
  if (filters.variantId)
    conditions.push({
      items: {
        some: {
          OR: [
            { variant_id: filters.variantId },
            {
              component_snapshot: {
                array_contains: [{ variant_id: filters.variantId }],
              },
            },
          ],
        },
      },
    });
  if (filters.batchState === 'UNBATCHED')
    conditions.push({ warehouse_batch_order: { is: null } });
  if (filters.batchState === 'BATCHED')
    conditions.push({ warehouse_batch_order: { isNot: null } });
  return {
    team_id: teamId,
    deleted_at: null,
    order_status: { notIn: ['CANCELLED', 'FULFILLED'] },
    payment_status: { notIn: ['REFUNDED', 'FAILED'] },
    ...(conditions.length ? { AND: conditions } : {}),
  };
}

@Injectable()
export class OrderPreparationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TeamWarehouseReadService,
  ) {}

  async orders(userId: string, query: OrderPreparationOrdersQueryDto) {
    await this.access.requireMembership(userId, query.teamId, true);
    const where = orderWhere(query.teamId, query);
    const [total, rows] = await Promise.all([
      this.prisma.orders.count({ where }),
      this.prisma.orders.findMany({
        where,
        select: orderSelection,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);
    const catalog = await this.catalog(rows);
    return {
      data: rows.map((order) => ({
        id: order.id,
        code: order.code,
        customerName: order.full_name,
        volunteerName:
          order.seller_name_snapshot?.trim() ||
          order.seller?.full_name ||
          order.created_by?.full_name ||
          null,
        createdAt: order.created_at.toISOString(),
        orderStatus: order.order_status,
        paymentStatus: order.payment_status,
        paymentMethod: order.payment_method,
        amountVnd: order.grand_total_vnd,
        batched: order.warehouse_batch_order !== null,
        items: expandOrderItems(order.items, catalog).map(itemView),
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async summary(userId: string, input: OrderPreparationSummaryDto) {
    await this.access.requireMembership(userId, input.teamId, true);
    const base = orderWhere(input.teamId, input.filters);
    const { mode, orderIds = [], excludedOrderIds = [] } = input.selection;
    const empty = {
      orderCount: 0,
      totalAmountVnd: 0,
      totalQuantity: 0,
      productCount: 0,
      unresolvedComboCount: 0,
      items: [] as OrderPreparationItemDto[],
    };
    if (mode === 'EXPLICIT' && orderIds.length === 0) return empty;
    const where: Prisma.ordersWhereInput = {
      ...base,
      ...(mode === 'EXPLICIT'
        ? { id: { in: orderIds } }
        : excludedOrderIds.length
          ? { id: { notIn: excludedOrderIds } }
          : {}),
    };
    // No page limit: ALL means every matching order, not just the visible page.
    const rows = await this.prisma.orders.findMany({
      where,
      select: orderSelection,
    });
    const catalog = await this.catalog(rows);
    const items = combinePickItems(
      rows.flatMap((order) => expandOrderItems(order.items, catalog)),
    ).map(itemView);
    return {
      orderCount: rows.length,
      totalAmountVnd: rows.reduce(
        (total, order) => total + order.grand_total_vnd,
        0,
      ),
      totalQuantity: items.reduce((total, item) => total + item.quantity, 0),
      productCount: items.length,
      unresolvedComboCount: items.filter((item) => item.isUnresolvedCombo)
        .length,
      items,
    };
  }

  private async catalog(orders: SelectedOrder[]) {
    const ids = collectVariantIds(orders.flatMap((order) => order.items));
    if (!ids.length) return new Map<string, Pick<PickItem, 'name' | 'sku'>>();
    const variants = await this.prisma.product_variants.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        sku: true,
        option1: true,
        option2: true,
        product: { select: { name: true } },
      },
    });
    return new Map(
      variants.map((variant) => [
        variant.id,
        { name: warehouseVariantName(variant), sku: variant.sku },
      ]),
    );
  }
}

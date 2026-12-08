import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { TeamOrderListQueryDto } from './dto/team-order-list-query.dto';
import { TeamOrderResponseDto } from './dto/team-order-response.dto';
import {
  deliveredOrdersWhere,
  describeOrderDelivery,
  orderDeliveryWarehouseSelection,
} from '../admin/warehouse/warehouse-legacy-policy';

const teamOrderInclude = {
  items: true,
  shipment: true,
  team: true,
  payments: true,
  warehouse_batch_order: { select: orderDeliveryWarehouseSelection },
} satisfies Prisma.ordersInclude;

@Injectable()
export class TeamOrdersService {
  constructor(private readonly prisma: PrismaService) {}

  private toOrderResponseDto(
    order: Prisma.ordersGetPayload<{ include: typeof teamOrderInclude }>,
  ): TeamOrderResponseDto {
    return {
      ...describeOrderDelivery(order),
      code: order.code,
      created_by_user_id: order.created_by_user_id,
      full_name: order.full_name,
      phone: order.phone,
      fulfillment_type: order.fulfillment_type,
      payment_method: order.payment_method,
      payment_status: order.payment_status,
      order_status: order.order_status,
      delivery_attempts: order.delivery_attempts,
      delivery_failed_at: order.delivery_failed_at ?? undefined,
      delivery_failed_reason: order.delivery_failed_reason ?? undefined,
      fulfilled_at: order.fulfilled_at ?? undefined,
      cancelled_at: order.cancelled_at ?? undefined,
      cancelled_reason: order.cancelled_reason ?? undefined,
      grand_total_vnd: order.grand_total_vnd,
      created_at: order.created_at,
      address: order.address,
      note: order.note,
      referral_code: order.team_assignment_source === 'REFERRAL' ? order.team?.code : undefined,
      shipment: order.shipment ? {
        status: order.shipment.status,
        assigned_user_id: order.shipment.assigned_user_id,
        assigned_name: order.shipment.assigned_name,
        assigned_phone: order.shipment.assigned_phone,
        pickup_eta: order.shipment.pickup_eta,
        delivered_at: order.shipment.delivered_at,
      } : null,
      items: order.items.map((item) => ({
        title: item.title_snapshot,
        variant_id: item.variant_id,
        combo_id: item.combo_id,
        unit_price_vnd: item.unit_price_vnd,
        quantity: item.quantity,
        line_total_vnd: item.line_total_vnd,
      })),
      team: order.team
        ? {
            id: order.team.id,
            code: order.team.code,
            name: order.team.name,
          }
        : undefined,
    };
  }

  async listOrdersForTeams(
    teamIds: string[],
    query: TeamOrderListQueryDto,
    isAdmin?: boolean,
  ) {
    if (teamIds.length === 0 && !isAdmin) {
      return {
        total: 0,
        totalAmountVnd: 0,
        page: query.page || 1,
        limit: query.limit || 30,
        data: [],
      };
    }

    const {
      page = 1,
      limit = 30,
      paymentStatus,
      paymentMethod,
      deliveryStatus,
      fulfillmentType,
      q,
      from,
      to,
    } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.ordersWhereInput = { deleted_at: null };

    if (!isAdmin) {
      where.team_id = { in: teamIds };
    }

    if (q) {
      where.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { full_name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (paymentStatus) {
      where.payment_status = paymentStatus;
    }

    if (paymentMethod) {
      where.payment_method = paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] };
    }

    if (deliveryStatus === 'DELIVERED') {
      where.AND = [deliveredOrdersWhere];
    }

    if (fulfillmentType) {
      where.fulfillment_type = fulfillmentType;
    }

    if (from && to) {
      where.created_at = {
        gte: from,
        lte: to,
      };
    } else if (from) {
      where.created_at = {
        gte: from,
      };
    } else if (to) {
      where.created_at = {
        lte: to,
      };
    }

    const [totals, orders] = await this.prisma.$transaction([
      this.prisma.orders.aggregate({ where, _count: true, _sum: { grand_total_vnd: true } }),
      this.prisma.orders.findMany({
        where,
        skip,
        take: limit,
        include: teamOrderInclude,
        orderBy: {
          created_at: 'desc',
        },
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

    return {
      total: totals._count,
      totalAmountVnd: totals._sum.grand_total_vnd ?? 0,
      page,
      limit,
      data: orders.map((order) => this.toOrderResponseDto(order)),
    };
  }

  async getOrderForTeams(teamIds: string[], code: string, isAdmin?: boolean) {
    const order = await this.prisma.orders.findUnique({
      where: { code, deleted_at: null },
      include: teamOrderInclude,
    });

    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }

    if (!isAdmin && (!order.team_id || !teamIds.includes(order.team_id))) {
      throw new ForbiddenException('ORDER_NOT_IN_TEAM');
    }

    return this.toOrderResponseDto(order);
  }
}

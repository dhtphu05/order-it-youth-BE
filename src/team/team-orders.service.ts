import { assertWarehouseAllowsDelete } from '../admin/warehouse/warehouse-legacy-policy';
import { lockPaymentOrder } from '../orders/helpers/lock-payment-order.helper';
import {
  ForbiddenException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { TeamOrderListQueryDto } from './dto/team-order-list-query.dto';
import { TeamOrderResponseDto } from './dto/team-order-response.dto';

@Injectable()
export class TeamOrdersService {
  constructor(private readonly prisma: PrismaService) {}

  private toOrderResponseDto(order: Prisma.ordersGetPayload<{ include: { items: true; team: true; shipment: true } }>): TeamOrderResponseDto {
    return {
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
        page: query.page || 1,
        limit: query.limit || 30,
        data: [],
      };
    }

    const {
      page = 1,
      limit = 30,
      paymentStatus,
      fulfillmentType,
      q,
      from,
      to,
    } = query;
    const skip = (page - 1) * limit;

    const where: Prisma.ordersWhereInput = {};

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

    const [total, orders] = await Promise.all([
      this.prisma.orders.count({ where }),
      this.prisma.orders.findMany({
        where,
        skip,
        take: limit,
        include: {
          items: true,
          payments: true,
          shipment: true,
          team: true,
        },
        orderBy: {
          created_at: 'desc',
        },
      }),
    ]);

    return {
      total,
      page,
      limit,
      data: orders.map((order) => this.toOrderResponseDto(order)),
    };
  }

  async getOrderForTeams(teamIds: string[], code: string, isAdmin?: boolean) {
    const order = await this.prisma.orders.findUnique({
      where: { code },
      include: {
        items: true,
        payments: true,
        shipment: true,
        team: true,
        warehouse_batch_order: { select: { batch: { select: { workflow_version: true } } } },
      },
    });

    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }

    if (!isAdmin && (!order.team_id || !teamIds.includes(order.team_id))) {
      throw new ForbiddenException('ORDER_NOT_IN_TEAM');
    }

    return {
      ...this.toOrderResponseDto(order),
      warehouse_workflow_version: order.warehouse_batch_order?.batch.workflow_version,
    };
  }

  async deleteOrder(teamIds: string[], code: string, isAdmin?: boolean) {
    const order = await this.prisma.orders.findUnique({
      where: { code },
    });

    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }

    if (!isAdmin && (!order.team_id || !teamIds.includes(order.team_id))) {
      throw new ForbiddenException('ORDER_NOT_IN_TEAM');
    }

    if (order.seller_name_snapshot != null) {
      throw new ConflictException({ error_code: 'SALE_ORDER_CANNOT_BE_DELETED',
        message: 'Đơn TNV cần được giữ để đối soát. Hãy liên hệ quản trị viên để hủy đơn chưa thanh toán.' });
    }

    await this.prisma.$transaction(async (tx) => {
      const current = await lockPaymentOrder(tx, order.id);
      if (!isAdmin && (!current.team_id || !teamIds.includes(current.team_id))) {
        throw new ForbiddenException('ORDER_NOT_IN_TEAM');
      }
      await assertWarehouseAllowsDelete(tx, order.id);
      await tx.orders.delete({ where: { code } });
    });

    return { ok: true, message: 'Order deleted successfully' };
  }
}

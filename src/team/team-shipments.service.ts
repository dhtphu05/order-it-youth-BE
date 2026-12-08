import {
  assertLegacyFulfilment,
  describeOrderDelivery,
  hasLegacyHandover,
  isVolunteerSale,
  orderDeliveryWarehouseSelection,
  teamWarehouseOrderFilter,
} from '../admin/warehouse/warehouse-legacy-policy';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, payment_status, Prisma, shipment_status } from '@prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  TeamAssignOrderDto,
  TeamMarkFailedDto,
  TeamMyShipmentsQueryDto,
  TeamStartDeliveryDto,
  TeamUnassignedShipmentsQueryDto,
} from './dto/team-shipments.dto';
import { TeamContext } from 'src/common/interfaces/team-context.interface';

const deliveryOrderInclude = {
  shipment: true,
  warehouse_batch_order: { select: orderDeliveryWarehouseSelection },
} satisfies Prisma.ordersInclude;

type DeliveryOrder = Prisma.ordersGetPayload<{ include: typeof deliveryOrderInclude }>;

function legacyOrderView<T extends Omit<DeliveryOrder, 'shipment'>>(
  { warehouse_batch_order, ...order }: T,
  shipment: DeliveryOrder['shipment'],
) {
  return { ...order, ...describeOrderDelivery({ ...order, shipment }, warehouse_batch_order) };
}

@Injectable()
export class TeamShipmentsService {
  constructor(private readonly prisma: PrismaService) {}

  private async findOrderAndValidate(
    code: string,
    teamContext: TeamContext,
    userId?: string,
    database: Prisma.TransactionClient = this.prisma,
  ) {
    const order = await database.orders.findUnique({
      where: { code, deleted_at: null },
      include: deliveryOrderInclude,
    });

    if (!order) {
      throw new NotFoundException('ORDER_NOT_FOUND');
    }

    if (!order.team_id || (!teamContext.isAdmin && !teamContext.teamIds.includes(order.team_id))) {
      throw new ForbiddenException('ORDER_NOT_IN_TEAM');
    }

    let shipment = order.shipment;
    if (!shipment) {
      if (userId) throw new ForbiddenException('NOT_ASSIGNED_TO_YOU');
      shipment = await database.shipments.create({
        data: {
          order_id: order.id,
          status: shipment_status.PENDING,
        },
      });
    }

    if (userId && shipment.assigned_user_id !== userId) {
      throw new ForbiddenException('NOT_ASSIGNED_TO_YOU');
    }

    return { order, shipment };
  }

  async listUnassignedOrdersForTeams(
    teamIds: string[],
    query: TeamUnassignedShipmentsQueryDto,
    isAdmin = false,
  ) {
    const { page = 1, limit = 20, status, q, paymentMethod } = query;
    const skip = (page - 1) * limit;

    if (teamIds.length === 0 && !isAdmin) {
      return { total: 0, totalAmountVnd: 0, page, limit, data: [] };
    }

    const where: Prisma.ordersWhereInput = {
      deleted_at: null,
      ...(isAdmin ? { team_id: { not: null } } : { team_id: { in: teamIds } }),
      NOT: teamWarehouseOrderFilter,
      order_status: { notIn: [OrderStatus.FULFILLED, OrderStatus.CANCELLED] },
      OR: [
        // Case 1: No shipment record created yet (Implicitly PENDING & Unassigned)
        { shipment: { is: null } },
        // Case 2: Shipment exists but matches criteria
        {
          shipment: {
            assigned_user_id: null,
            status: status ?? shipment_status.PENDING,
          },
        },
      ],
    };

    if (paymentMethod) {
      where.payment_method = paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] };
    }

    if (q) {
      where.AND = [{ OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { full_name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
      ] }];
    }

    const [totals, orders] = await this.prisma.$transaction([
      this.prisma.orders.aggregate({ where, _count: true, _sum: { grand_total_vnd: true } }),
      this.prisma.orders.findMany({
        where,
        skip,
        take: limit,
        include: { ...deliveryOrderInclude, items: true, team: true },
        orderBy: { created_at: 'desc' },
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

    return {
      total: totals._count, totalAmountVnd: totals._sum.grand_total_vnd ?? 0, page, limit,
      data: orders.map(order => legacyOrderView(order, order.shipment)),
    };
  }

  async listMyShipments(userId: string, query: TeamMyShipmentsQueryDto, teamContext: TeamContext) {
    const { page = 1, limit = 20, status, q, paymentMethod } = query;
    const skip = (page - 1) * limit;

    const orderWhere: Prisma.ordersWhereInput = {
      deleted_at: null,
      NOT: teamWarehouseOrderFilter,
      ...(!teamContext.isAdmin ? { team_id: { in: teamContext.teamIds } } : {}),
    };
    const where: Prisma.shipmentsWhereInput = { assigned_user_id: userId, order: orderWhere };

    if (paymentMethod) {
      orderWhere.payment_method = paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] };
    }

    if (status) {
      where.status = status;
    }

    if (q) {
      orderWhere.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { full_name: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [totals, shipments] = await this.prisma.$transaction([
      this.prisma.orders.aggregate({ where: { shipment: { is: where } }, _count: true, _sum: { grand_total_vnd: true } }),
      this.prisma.shipments.findMany({
        where,
        skip,
        take: limit,
        include: {
          order: {
            include: { items: true, team: true, warehouse_batch_order: deliveryOrderInclude.warehouse_batch_order },
          },
        },
        orderBy: { created_at: 'desc' },
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

    return {
      total: totals._count, totalAmountVnd: totals._sum.grand_total_vnd ?? 0, page, limit,
      data: shipments.map(({ order, ...shipment }) => ({ ...shipment, order: legacyOrderView(order, shipment) })),
    };
  }

  private ensureMutable(order: { order_status: OrderStatus }, shipment: { status: shipment_status }) {
    if (
      order.order_status === OrderStatus.FULFILLED || order.order_status === OrderStatus.CANCELLED ||
      shipment.status === shipment_status.DELIVERED
    ) throw new ConflictException('DELIVERY_STATE_CHANGED');
  }

  // Lock the order before changing its responsibility. Cancellation and outcomes use
  // the same order-first write order; the shipment predicate catches a handover race.
  private async lockShipmentState(
    database: Prisma.TransactionClient,
    order: DeliveryOrder,
    shipment: { id: string; assigned_user_id: string | null; status: shipment_status },
    orderData: Prisma.ordersUpdateManyMutationInput = {},
    starting = false,
  ) {
    const updated = await database.orders.updateMany({
      where: {
        id: order.id,
        team_id: order.team_id,
        deleted_at: null,
        stock_restored_at: null,
        order_status: { notIn: [OrderStatus.FULFILLED, OrderStatus.CANCELLED] },
        shipment: { is: { id: shipment.id, assigned_user_id: shipment.assigned_user_id, status: shipment.status } },
        AND: [{ order_status: order.order_status }, { payment_status: order.payment_status }],
      },
      data: { ...orderData, updated_at: new Date() },
    });
    if (updated.count !== 1) throw new ConflictException('DELIVERY_STATE_CHANGED');
    await assertLegacyFulfilment(database, order.id, starting ? { order } : undefined);
  }

  private async updateShipmentState(
    database: Prisma.TransactionClient,
    order: DeliveryOrder,
    shipment: { id: string; assigned_user_id: string | null; status: shipment_status },
    data: Prisma.shipmentsUncheckedUpdateManyInput,
    orderData: Prisma.ordersUpdateManyMutationInput = {},
    starting = false,
  ) {
    await this.lockShipmentState(database, order, shipment, orderData, starting);
    const updated = await database.shipments.updateMany({
      where: { id: shipment.id, order_id: order.id, assigned_user_id: shipment.assigned_user_id, status: shipment.status },
      data,
    });
    if (updated.count !== 1) throw new ConflictException('DELIVERY_STATE_CHANGED');
  }

  private mayResetFailedShipment(order: DeliveryOrder, status: shipment_status) {
    return status === 'FAILED'
      && (!isVolunteerSale(order) || hasLegacyHandover(order.warehouse_batch_order));
  }

  private async lockStaffAssignee(database: Prisma.TransactionClient, teamId: string, assigneeUserId: string) {
    // Keep eligibility true until commit, including a concurrent team/member
    // removal or account-role change. This mirrors creator checkout locks.
    const eligibleTargets = await database.$queryRaw<{ id: string }[]>`
      SELECT m.id FROM team_members m
      JOIN users u ON u.id = m.user_id
      JOIN teams t ON t.id = m.team_id
      WHERE m.team_id = ${teamId}::uuid AND m.user_id = ${assigneeUserId}::uuid
        AND m.role IN ('STAFF', 'MANAGER') AND u.role = 'STAFF' AND t.is_active = TRUE
      FOR SHARE OF m, u, t`;
    if (!eligibleTargets.length) throw new ForbiddenException('ASSIGNEE_NOT_IN_TEAM');
    const membership = await database.team_members.findFirst({
      where: { team_id: teamId, user_id: assigneeUserId, role: { in: ['STAFF', 'MANAGER'] }, team: { is_active: true }, user: { role: 'STAFF' } },
      include: { user: true, team: true },
    });
    if (!membership || membership.user.role !== 'STAFF' || !membership.team.is_active || !['STAFF', 'MANAGER'].includes(membership.role)) {
      throw new ForbiddenException('ASSIGNEE_NOT_IN_TEAM');
    }
    return membership.user;
  }

  async assignSelfToOrder(user: any, teamContext: TeamContext, code: string) {
    await this.prisma.$transaction(async (database) => {
      const { order, shipment } = await this.findOrderAndValidate(code, teamContext, undefined, database);
      this.ensureMutable(order, shipment);
      if (shipment.assigned_user_id && shipment.assigned_user_id !== user.id) {
        throw new ForbiddenException('ALREADY_ASSIGNED');
      }
      const assignee = teamContext.isAdmin ? user : await this.lockStaffAssignee(database, order.team_id!, user.id);
      const resetFailed = this.mayResetFailedShipment(order, shipment.status);
      await this.updateShipmentState(database, order, shipment, {
        assigned_user_id: user.id,
        assigned_name: assignee.full_name,
        assigned_phone: assignee.phone,
        status: shipment.status === shipment_status.PENDING || resetFailed ? shipment_status.ASSIGNED : shipment.status,
      }, resetFailed ? { order_status: order.payment_status === 'SUCCESS' ? OrderStatus.PAID : OrderStatus.CREATED } : {});
    });
    return { ok: true };
  }

  async unassignSelf(user: any, teamContext: TeamContext, code: string) {
    await this.prisma.$transaction(async (database) => {
      const { order, shipment } = await this.findOrderAndValidate(code, teamContext, user.id, database);
      this.ensureMutable(order, shipment);
      if (shipment.status !== shipment_status.ASSIGNED && shipment.status !== shipment_status.PENDING) throw new ConflictException('DELIVERY_ALREADY_STARTED');
      await this.updateShipmentState(database, order, shipment, {
        assigned_user_id: null, assigned_name: null, assigned_phone: null, status: shipment_status.PENDING,
      });
    });
    return { ok: true };
  }

  async assignOrderToUserAsManager(
    user: any,
    teamContext: TeamContext,
    code: string,
    dto: TeamAssignOrderDto,
  ) {
    await this.prisma.$transaction(async (database) => {
      const { order, shipment } = await this.findOrderAndValidate(code, teamContext, undefined, database);
      this.ensureMutable(order, shipment);
      if (!teamContext.isAdmin && teamContext.rolesByTeam[order.team_id!] !== 'MANAGER' &&
        order.created_by_user_id !== user.id && shipment.assigned_user_id !== user.id) {
        throw new ForbiddenException('CANNOT_REASSIGN_ORDER');
      }
      const assignee = await this.lockStaffAssignee(database, order.team_id!, dto.assigneeUserId);
      const resetFailed = this.mayResetFailedShipment(order, shipment.status);
      await this.updateShipmentState(database, order, shipment, {
        assigned_user_id: dto.assigneeUserId,
        assigned_name: assignee.full_name,
        assigned_phone: assignee.phone,
        status: shipment.status === shipment_status.PENDING || resetFailed ? shipment_status.ASSIGNED : shipment.status,
        ...(dto.pickupEta ? { pickup_eta: dto.pickupEta } : {}),
      }, resetFailed ? { order_status: order.payment_status === 'SUCCESS' ? OrderStatus.PAID : OrderStatus.CREATED } : {});
    });
    return { ok: true };
  }

  async startDelivery(user: any, teamContext: TeamContext, code: string, dto: TeamStartDeliveryDto) {
    await this.prisma.$transaction(async (database) => {
      const { order, shipment } = await this.findOrderAndValidate(code, teamContext, user.id, database);
      this.ensureMutable(order, shipment);
      if (shipment.status !== shipment_status.ASSIGNED) throw new ConflictException('DELIVERY_STATE_CHANGED');
      await this.updateShipmentState(database, order, shipment, {
        status: shipment_status.IN_TRANSIT,
        ...(dto.pickupEta ? { pickup_eta: dto.pickupEta } : {}),
      }, {}, true);
    });
    return { ok: true };
  }

  async markDelivered(user: any, teamContext: TeamContext, code: string) {
    const completedAt = new Date();
    return this.recordDeliveryOutcome(
      user.id, teamContext, code,
      { order_status: OrderStatus.FULFILLED, fulfilled_at: completedAt },
      { status: shipment_status.DELIVERED, delivered_at: completedAt },
    );
  }

  async markFailed(
    user: any,
    teamContext: TeamContext,
    code: string,
    dto: TeamMarkFailedDto,
  ) {
    return this.recordDeliveryOutcome(
      user.id, teamContext, code,
      {
        order_status: OrderStatus.DELIVERY_FAILED,
        delivery_attempts: { increment: 1 },
        delivery_failed_at: new Date(),
        delivery_failed_reason: dto.reason,
      },
      { status: shipment_status.FAILED },
    );
  }

  private async recordDeliveryOutcome(
    userId: string,
    teamContext: TeamContext,
    code: string,
    orderData: Prisma.ordersUpdateManyMutationInput,
    shipmentData: Prisma.shipmentsUpdateManyMutationInput,
  ) {
    await this.prisma.$transaction(async (database) => {
      const { order, shipment } = await this.findOrderAndValidate(code, teamContext, userId, database);
      if (
        order.order_status === OrderStatus.FULFILLED ||
        order.order_status === OrderStatus.CANCELLED ||
        shipment.status !== shipment_status.IN_TRANSIT
      ) {
        throw new ConflictException('DELIVERY_STATE_CHANGED');
      }

      const updatedOrder = await database.orders.updateMany({
        where: {
          id: order.id,
          team_id: order.team_id,
          deleted_at: null,
          stock_restored_at: null,
          order_status: { notIn: [OrderStatus.FULFILLED, OrderStatus.CANCELLED] },
          AND: [{ order_status: order.order_status }],
          shipment: { is: { id: shipment.id, assigned_user_id: userId, status: shipment_status.IN_TRANSIT } },
        },
        data: orderData,
      });
      if (updatedOrder.count !== 1) throw new ConflictException('DELIVERY_STATE_CHANGED');
      await assertLegacyFulfilment(database, order.id, {
        order,
        allowFailureReport: shipmentData.status === shipment_status.FAILED,
      });

      const updatedShipment = await database.shipments.updateMany({
        where: {
          id: shipment.id,
          order_id: order.id,
          assigned_user_id: userId,
          status: shipment_status.IN_TRANSIT,
        },
        data: shipmentData,
      });
      if (updatedShipment.count !== 1) throw new ConflictException('DELIVERY_STATE_CHANGED');
    });

    return { ok: true };
  }

  async publicAssignShipper(user: any, teamContext: TeamContext, code: string, assigneeUserId: string) {
    // Keep the legacy request shape, but require the same authenticated policy.
    return this.assignOrderToUserAsManager(user, teamContext, code, { assigneeUserId });
  }
}

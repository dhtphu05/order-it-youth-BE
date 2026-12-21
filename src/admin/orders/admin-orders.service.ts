import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  OrderStatus,
  Prisma,
  fulfillment_type,
  payment_status,
  warehouse_handover_status,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OrdersService } from '../../orders/orders.service';
import { TeamWarehouseCommands } from '../warehouse/team-warehouse-commands.service';
import {
  assertLegacyFulfilment,
  deliveredOrdersWhere,
  describeOrderDelivery,
  isVolunteerSale,
  orderDeliveryWarehouseSelection,
  teamWarehouseConflict,
} from '../warehouse/warehouse-legacy-policy';
import { CheckoutOrderDto } from '../../orders/dto/checkout-order.dto';
import {
  assertOrderNotDeleted,
  lockPaymentOrder,
  lockPendingPaymentOrder,
  orderStatusAfterPayment,
} from '../../orders/helpers/lock-payment-order.helper';
import { archiveOrder, orderDeletionBlocker } from './admin-order-deletion';
import {
  AdminConfirmPaymentDto,
  AdminOrderListQueryDto,
} from './dto/admin-order.dto';
import {
  AdminCancelOrderDto,
  AdminCompleteFulfilmentDto,
  AdminFailFulfilmentDto,
  AdminRetryFulfilmentDto,
  AdminStartFulfilmentDto,
} from './dto/admin-fulfilment.dto';

import { writeOrderExport } from './admin-orders-excel';

const warehouseOrderInclude = { warehouse_batch_order: { select: orderDeliveryWarehouseSelection } };

@Injectable()
export class AdminOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
    @Optional() private readonly teamWarehouse?: TeamWarehouseCommands,
  ) {}

  private listWhere(query: AdminOrderListQueryDto) {
    const showDeleted = query.visibility === 'deleted';
    const where: Prisma.ordersWhereInput = {
      deleted_at: showDeleted ? { not: null } : null,
    };

    if (query.paymentStatus) {
      where.payment_status = query.paymentStatus;
    }
    if (query.paymentMethod) {
      where.payment_method = query.paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] };
    }
    if (query.deliveryStatus === 'DELIVERED') {
      where.AND = [deliveredOrdersWhere];
    }
    if (query.fulfillmentType) {
      where.fulfillment_type = query.fulfillmentType;
    }
    if (query.from || query.to) {
      const createdAtFilter: Prisma.DateTimeFilter = {};
      if (query.from) {
        createdAtFilter.gte = query.from;
      }
      if (query.to) {
        createdAtFilter.lte = query.to;
      }
      where.created_at = createdAtFilter;
    }
    if (query.q) {
      where.OR = [
        { code: { contains: query.q, mode: 'insensitive' } },
        { full_name: { contains: query.q, mode: 'insensitive' } },
        { phone: { contains: query.q, mode: 'insensitive' } },
        { email: { contains: query.q, mode: 'insensitive' } },
      ] as Prisma.ordersWhereInput[];
    }
    return where;
  }

  exportOrders(query: AdminOrderListQueryDto) {
    return writeOrderExport(
      this.prisma,
      this.listWhere(query),
      query.visibility === 'deleted' ? 'deleted_at' : 'created_at',
    );
  }

  async list(query: AdminOrderListQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const showDeleted = query.visibility === 'deleted';
    const where = this.listWhere(query);

    const [totals, data] = await this.prisma.$transaction([
      this.prisma.orders.aggregate({ where, _count: true, _sum: { grand_total_vnd: true } }),
      this.prisma.orders.findMany({
        where,
        include: { ...this.orderInclude(), ...warehouseOrderInclude },
        orderBy: showDeleted
          ? [{ deleted_at: 'desc' }, { id: 'desc' }]
          : [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

    return {
      total: totals._count,
      totalAmountVnd: totals._sum.grand_total_vnd ?? 0,
      page,
      limit,
      data: data.map(({ warehouse_batch_order, ...order }) => ({
        ...order,
        ...describeOrderDelivery(order, warehouse_batch_order),
      })),
    };
  }

  async getByCode(code: string) {
    const order = await this.prisma.orders.findUnique({
      where: { code },
      include: {
        ...this.orderInclude(),
        ...warehouseOrderInclude,
      },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    const can_delete = !(await orderDeletionBlocker(this.prisma, order));
    const { warehouse_batch_order, ...detail } = order;
    return {
      ...detail,
      can_delete,
      ...describeOrderDelivery(detail, warehouse_batch_order),
    };
  }

  async confirmPayment(code: string, dto: AdminConfirmPaymentDto) {
    const order = await this.prisma.orders.findUnique({
      where: { code },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.payment_status !== payment_status.PENDING) {
      throw new BadRequestException('Order is not pending payment');
    }

    const now = new Date();
    const amountVnd = dto.amountVnd ?? order.grand_total_vnd;
    const paidAt = dto.paidAt ?? now;
    const force = dto.force ?? false;
    const transactionId =
      dto.transactionId ?? `AUTO-${order.code}-${now.getTime()}`;
    const providerPayload = dto.providerPayload
      ? { ...dto.providerPayload }
      : undefined;

    if (!force && amountVnd !== order.grand_total_vnd) {
      throw new BadRequestException('Amount does not match order total');
    }

    if (dto.transactionId) {
      const duplicate = await this.prisma.payments.findFirst({
        where: { transaction_id: dto.transactionId },
      });
      if (duplicate) {
        throw new ConflictException('Transaction ID already used');
      }
    }

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const lockedOrder = await lockPendingPaymentOrder(tx, order.id);
      const pendingPayment = await tx.payments.findFirst({
        where: { order_id: order.id, status: payment_status.PENDING },
        orderBy: { created_at: 'desc' },
      });

      if (pendingPayment) {
        await tx.payments.update({
          where: { id: pendingPayment.id },
          data: {
            status: payment_status.SUCCESS,
            amount_vnd: amountVnd,
            transaction_id: transactionId,
            provider_payload: providerPayload,
            paid_at: paidAt,
          },
        });
      } else {
        await tx.payments.create({
          data: {
            order_id: order.id,
            status: payment_status.SUCCESS,
            method: order.payment_method,
            amount_vnd: amountVnd,
            transaction_id: transactionId,
            provider_payload: providerPayload,
            paid_at: paidAt,
            reference_code: order.code,
          },
        });
      }

      const updated = await tx.orders.update({
        where: { id: order.id },
        data: {
          payment_status: payment_status.SUCCESS,
          order_status: orderStatusAfterPayment(lockedOrder.order_status),
          paid_at: paidAt,
        },
        include: this.orderInclude(),
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: force ? 'FORCE_CONFIRM_PAYMENT' : 'CONFIRM_PAYMENT',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            amount_vnd: amountVnd,
            transaction_id: transactionId,
            force,
            paid_at: paidAt,
            provider_payload: providerPayload ?? null,
          },
        },
      });

      return updated;
    });

    return updatedOrder;
  }

  async startFulfilment(code: string, dto: AdminStartFulfilmentDto) {
    const order = await this.loadOrder(code);
    this.ensureTransition(
      order.order_status,
      [OrderStatus.PAID],
      OrderStatus.FULFILLING,
    );

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const current = await lockPaymentOrder(tx, order.id);
      assertOrderNotDeleted(current);
      this.ensureTransition(current.order_status, [OrderStatus.PAID], OrderStatus.FULFILLING);
      await assertLegacyFulfilment(tx, order.id, { order: current });
      const updated = await tx.orders.update({
        where: { id: order.id },
        data: { order_status: OrderStatus.FULFILLING },
        include: this.orderInclude(),
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: 'FULFILMENT_START',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            note: dto.note ?? null,
          },
        },
      });

      return updated;
    });

    return updatedOrder;
  }

  async failFulfilment(code: string, dto: AdminFailFulfilmentDto) {
    const order = await this.loadOrder(code);
    this.ensureTransition(
      order.order_status,
      [OrderStatus.FULFILLING],
      OrderStatus.DELIVERY_FAILED,
    );

    const now = new Date();

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const current = await lockPaymentOrder(tx, order.id);
      assertOrderNotDeleted(current);
      this.ensureTransition(current.order_status, [OrderStatus.FULFILLING], OrderStatus.DELIVERY_FAILED);
      await assertLegacyFulfilment(tx, order.id, { order: current, allowFailureReport: true });
      if (isVolunteerSale(current)) {
        await tx.shipments.updateMany({
          where: { order_id: order.id, status: { not: 'DELIVERED' } },
          data: { status: 'FAILED' },
        });
      }
      const updated = await tx.orders.update({
        where: { id: order.id },
        data: {
          order_status: OrderStatus.DELIVERY_FAILED,
          delivery_failed_at: now,
          delivery_failed_reason: dto.reason_code,
          delivery_attempts: { increment: 1 },
        },
        include: this.orderInclude(),
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: 'FULFILMENT_FAIL',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            reason_code: dto.reason_code,
            note: dto.note ?? null,
            delivery_attempts: updated.delivery_attempts,
          },
        },
      });

      return updated;
    });

    return updatedOrder;
  }

  async retryFulfilment(code: string, dto: AdminRetryFulfilmentDto) {
    const order = await this.loadOrder(code);
    this.ensureTransition(
      order.order_status,
      [OrderStatus.DELIVERY_FAILED],
      OrderStatus.FULFILLING,
    );

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const current = await lockPaymentOrder(tx, order.id);
      assertOrderNotDeleted(current);
      this.ensureTransition(current.order_status, [OrderStatus.DELIVERY_FAILED], OrderStatus.FULFILLING);
      await assertLegacyFulfilment(tx, order.id, { order: current });
      const updated = await tx.orders.update({
        where: { id: order.id },
        data: { order_status: OrderStatus.FULFILLING },
        include: this.orderInclude(),
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: 'FULFILMENT_RETRY',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            note: dto.note ?? null,
          },
        },
      });

      return updated;
    });

    return updatedOrder;
  }

  async completeFulfilment(code: string, dto: AdminCompleteFulfilmentDto) {
    const order = await this.loadOrder(code);
    this.ensureTransition(
      order.order_status,
      [OrderStatus.FULFILLING],
      OrderStatus.FULFILLED,
    );

    const fulfilledAt = dto.fulfilled_at
      ? new Date(dto.fulfilled_at)
      : new Date();
    if (Number.isNaN(fulfilledAt.getTime())) {
      throw new BadRequestException('fulfilled_at must be a valid ISO string');
    }

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const current = await lockPaymentOrder(tx, order.id);
      assertOrderNotDeleted(current);
      this.ensureTransition(current.order_status, [OrderStatus.FULFILLING], OrderStatus.FULFILLED);
      await assertLegacyFulfilment(tx, order.id, { order: current });
      if (isVolunteerSale(current)) {
        await tx.shipments.updateMany({
          where: { order_id: order.id, status: { not: 'DELIVERED' } },
          data: { status: 'DELIVERED', delivered_at: fulfilledAt },
        });
      }
      const updated = await tx.orders.update({
        where: { id: order.id },
        data: {
          order_status: OrderStatus.FULFILLED,
          fulfilled_at: fulfilledAt,
        },
        include: this.orderInclude(),
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: 'FULFILMENT_COMPLETE',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            note: dto.note ?? null,
            fulfilled_at: fulfilledAt,
          },
        },
      });

      return updated;
    });

    return updatedOrder;
  }

  async cancel(code: string, dto: AdminCancelOrderDto, adminId?: string) {
    const order = await this.loadOrder(code);
    if (order.warehouse_batch_order?.batch.workflow_version === 2) {
      if (!adminId || !this.teamWarehouse) throw teamWarehouseConflict();
      await this.teamWarehouse.cancelAsAdmin(adminId, order.id, dto);
      return this.getByCode(code);
    }
    const pendingPublicSale =
      order.seller_name_snapshot != null &&
      order.payment_status === payment_status.PENDING;

    if (
      order.order_status === OrderStatus.CANCELLED &&
      (order.stock_restored_at || pendingPublicSale)
    ) {
      return this.getByCode(code);
    }

    if (pendingPublicSale) {
      return this.cancelPendingPublicSale(order, dto);
    }

    this.ensureTransition(
      order.order_status,
      [
        OrderStatus.CREATED,
        OrderStatus.PAID,
        OrderStatus.FULFILLING,
        OrderStatus.DELIVERY_FAILED,
      ],
      OrderStatus.CANCELLED,
    );

    const cancelledAt = new Date();

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      assertOrderNotDeleted(await lockPaymentOrder(tx, order.id));
      await assertLegacyFulfilment(tx, order.id);
      const updated = await tx.orders.update({
        where: { id: order.id },
        data: {
          order_status: OrderStatus.CANCELLED,
          cancelled_at: cancelledAt,
          cancelled_reason: dto.reason,
        },
        include: this.orderInclude(),
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: 'CANCEL_ORDER',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            reason: dto.reason,
          },
        },
      });

      return updated;
    });

    return updatedOrder;
  }

  private async cancelPendingPublicSale(
    order: { id: string; code: string },
    dto: AdminCancelOrderDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const changed = await tx.orders.updateMany({
        where: {
          id: order.id,
          deleted_at: null,
          order_status: OrderStatus.CREATED,
          payment_status: payment_status.PENDING,
          stock_restored_at: null,
        },
        data: {
          order_status: OrderStatus.CANCELLED,
          cancelled_at: now,
          cancelled_reason: dto.reason,
        },
      });
      if (changed.count !== 1) {
        const current = await tx.orders.findUnique({
          where: { id: order.id },
          include: this.orderInclude(),
        });
        if (current) assertOrderNotDeleted(current);
        if (
          current?.order_status === OrderStatus.CANCELLED &&
          current.seller_name_snapshot != null &&
          current.payment_status === payment_status.PENDING
        ) {
          return current;
        }
        throw new ConflictException({
          error_code: 'INVALID_STATUS_TRANSITION',
          message: 'Đơn hàng đã thay đổi. Vui lòng tải lại trước khi hủy.',
        });
      }
      // Bàn giao kho cũng khóa đơn, nên trạng thái được đọc sau khi giữ khóa.
      const warehouseRow = await tx.warehouse_batch_orders.findUnique({
        where: { order_id: order.id },
        select: { status: true, batch: { select: { workflow_version: true } } },
      });
      if (warehouseRow?.batch?.workflow_version === 2) throw teamWarehouseConflict();
      const warehouseHandedOver =
        warehouseRow?.status === warehouse_handover_status.HANDED_OVER;
      const restoredVariants = warehouseHandedOver
        ? {}
        : await this.restorePublicSaleStock(tx, order.id, now);
      await tx.audit_logs.create({
        data: {
          actor_user_id: null,
          action: 'CANCEL_PENDING_SALE',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            reason: dto.reason,
            warehouse_handed_over: warehouseHandedOver,
            restored_variants: restoredVariants,
          },
        },
      });
      return tx.orders.findUnique({
        where: { id: order.id },
        include: this.orderInclude(),
      });
    });
  }

  private async restorePublicSaleStock(
    tx: Prisma.TransactionClient,
    orderId: string,
    restoredAt: Date,
  ) {
    const items = await tx.order_items.findMany({ where: { order_id: orderId } });
    const quantities = new Map<string, number>();
    for (const item of items) {
      if (item.variant_id) {
        quantities.set(
          item.variant_id,
          (quantities.get(item.variant_id) ?? 0) + item.quantity,
        );
      } else if (Array.isArray(item.component_snapshot)) {
        for (const component of item.component_snapshot) {
          if (!component || typeof component !== 'object') continue;
          const part = component as { variant_id?: unknown; quantity?: unknown };
          if (
            typeof part.variant_id === 'string' &&
            typeof part.quantity === 'number' &&
            Number.isInteger(part.quantity) &&
            part.quantity > 0
          ) {
            quantities.set(
              part.variant_id,
              (quantities.get(part.variant_id) ?? 0) +
                part.quantity * item.quantity,
            );
          }
        }
      }
    }
    for (const [id, quantity] of [...quantities].sort(([left], [right]) => left.localeCompare(right))) {
      await tx.product_variants.update({
        where: { id },
        data: { stock: { increment: quantity } },
      });
    }
    if (quantities.size > 0) {
      await tx.orders.update({
        where: { id: orderId },
        data: { stock_restored_at: restoredAt },
      });
    }
    return Object.fromEntries(quantities);
  }

  private async loadOrder(code: string) {
    const order = await this.prisma.orders.findUnique({
      where: { code },
      include: { warehouse_batch_order: { select: { batch: { select: { workflow_version: true } } } } },
    });
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    assertOrderNotDeleted(order);
    return order;
  }

  private ensureTransition(
    current: OrderStatus,
    allowed: OrderStatus[],
    target: OrderStatus,
  ) {
    if (!allowed.includes(current)) {
      throw new ConflictException({
        error_code: 'INVALID_STATUS_TRANSITION',
        message: `Cannot change order_status from ${current} to ${target}.`,
        details: { from: current, to: target },
      });
    }
  }

  private orderInclude() {
    return {
      items: true,
      payments: true,
      shipment: true,
      team: { select: { id: true, code: true, name: true } },
    };
  }
  async deleteOrder(id: string, adminId: string) {
    return this.prisma.$transaction((tx) => archiveOrder(tx, id, adminId));
  }
}

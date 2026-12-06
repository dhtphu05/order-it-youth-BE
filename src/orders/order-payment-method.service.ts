import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeAccountRole } from '../auth/authenticated-user';
import { PrismaService } from '../prisma/prisma.service';
import { lockPaymentOrder } from './helpers/lock-payment-order.helper';
import {
  ChangeOrderPaymentMethodDto,
  OrderPaymentMethodResponseDto,
} from './order-payment-method.dto';

type Order = Prisma.ordersGetPayload<Record<string, never>>;
type Database = Prisma.TransactionClient;
const hidden = () => new NotFoundException('Không tìm thấy đơn hàng.');
const editable = (order: Order) =>
  !order.deleted_at &&
  !order.stock_restored_at &&
  order.order_status !== 'CANCELLED' &&
  ['PENDING', 'SUCCESS'].includes(order.payment_status);

@Injectable()
export class OrderPaymentMethodService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    actorId: string,
    code: string,
  ): Promise<OrderPaymentMethodResponseDto> {
    const order = await this.prisma.orders.findUnique({ where: { code } });
    if (!order || order.deleted_at) throw hidden();
    const canEdit = await this.canEdit(this.prisma, actorId, order, false);
    return {
      payment_method: order.payment_method,
      can_edit: canEdit && editable(order),
    };
  }

  async update(
    actorId: string,
    code: string,
    input: ChangeOrderPaymentMethodDto,
  ): Promise<OrderPaymentMethodResponseDto> {
    const match = await this.prisma.orders.findUnique({
      where: { code },
      select: { id: true },
    });
    if (!match) throw hidden();
    return this.prisma.$transaction(async (tx) => {
      // Shipment and warehouse responsibility changes also acquire the order first.
      const order = await lockPaymentOrder(tx, match.id);
      if (order.deleted_at) throw hidden();
      const canEdit = await this.canEdit(tx, actorId, order, true);
      if (!canEdit)
        throw new ForbiddenException(
          'Bạn không có quyền sửa nhãn phương thức thanh toán của đơn này.',
        );
      if (!editable(order))
        throw new ConflictException({
          error_code: 'ORDER_PAYMENT_METHOD_NOT_EDITABLE',
          message:
            'Đơn này không còn cho phép sửa nhãn phương thức thanh toán.',
        });
      if (order.payment_method === input.payment_method)
        return { payment_method: order.payment_method, can_edit: true };
      if (order.payment_method !== input.expected_payment_method)
        throw new ConflictException({
          error_code: 'ORDER_PAYMENT_METHOD_CONFLICT',
          message:
            'Phương thức thanh toán đã được người khác cập nhật. Vui lòng tải lại đơn rồi thử lại.',
        });
      const previousMethod = order.payment_method;
      await tx.orders.update({
        where: { id: order.id },
        data: { payment_method: input.payment_method },
      });
      await tx.audit_logs.create({
        data: {
          actor_user_id: actorId,
          action: 'ORDER_PAYMENT_METHOD_CHANGED',
          entity: 'ORDER',
          entity_id: order.id,
          details: {
            code: order.code,
            before_method: previousMethod,
            after_method: input.payment_method,
          },
        },
      });
      return { payment_method: input.payment_method, can_edit: true };
    });
  }

  private async canEdit(
    db: Database,
    actorId: string,
    order: Order,
    lock: boolean,
  ): Promise<boolean> {
    const actor = lock
      ? (
          await db.$queryRaw<{ id: string; role: string }[]>`
          SELECT id, role FROM users WHERE id = ${actorId}::uuid FOR SHARE
        `
        )[0]
      : await db.users.findUnique({
          where: { id: actorId },
          select: { id: true, role: true },
        });
    if (!actor) throw new UnauthorizedException('ACCOUNT_NOT_FOUND');
    const role = normalizeAccountRole(actor.role);
    if (role === 'ADMIN') return true;
    if (!order.team_id) throw hidden();
    const membership = lock
      ? (
          await db.$queryRaw<{ role: string }[]>`
          SELECT m.role FROM team_members m JOIN teams t ON t.id = m.team_id
          WHERE m.user_id = ${actorId}::uuid AND m.team_id = ${order.team_id}::uuid
            AND m.role IN ('STAFF', 'MANAGER', 'SHIPPER') AND t.is_active
          FOR SHARE OF m, t
        `
        )[0]
      : await db.team_members.findFirst({
          where: {
            user_id: actorId,
            team_id: order.team_id,
            role: { in: ['STAFF', 'MANAGER', 'SHIPPER'] },
            team: { is_active: true },
          },
          select: { role: true },
        });
    if (!membership) throw hidden();
    if (
      membership.role === 'MANAGER' ||
      order.created_by_user_id === actorId ||
      order.seller_user_id === actorId
    )
      return true;
    if (lock) {
      await db.$queryRaw`SELECT id FROM shipments WHERE order_id = ${order.id}::uuid FOR SHARE`;
      await db.$queryRaw`SELECT id FROM warehouse_batch_orders WHERE order_id = ${order.id}::uuid FOR SHARE`;
    }
    const [shipment, warehouse] = await Promise.all([
      db.shipments.findUnique({
        where: { order_id: order.id },
        select: { assigned_user_id: true },
      }),
      db.warehouse_batch_orders.findUnique({
        where: { order_id: order.id },
        select: {
          volunteer_id: true,
          recipient_id: true,
          handed_over_at: true,
          batch: { select: { workflow_version: true } },
        },
      }),
    ]);
    const warehouseOwner =
      warehouse?.volunteer_id ??
      (warehouse?.batch.workflow_version === 1 && warehouse.handed_over_at
        ? warehouse.recipient_id
        : null);
    return shipment?.assigned_user_id === actorId || warehouseOwner === actorId;
  }
}

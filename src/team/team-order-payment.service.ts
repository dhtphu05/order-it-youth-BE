import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  payment_method,
  payment_status,
  Prisma,
} from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import {
  lockPaymentOrder,
  orderStatusAfterPayment,
} from '../orders/helpers/lock-payment-order.helper';

export class TeamConfirmPaymentDto {
  @IsIn([payment_method.CASH, payment_method.MANUAL_TRANSFER])
  method: typeof payment_method.CASH | typeof payment_method.MANUAL_TRANSFER;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(160)
  transactionId?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(300)
  note?: string;
}

@Injectable()
export class TeamOrderPaymentService {
  constructor(private readonly prisma: PrismaService) {}

  async confirm(actorId: string, code: string, input: TeamConfirmPaymentDto) {
    const match = await this.prisma.orders.findUnique({
      where: { code },
      select: { id: true },
    });
    if (!match) throw new NotFoundException('Không tìm thấy đơn hàng.');

    try {
      return await this.prisma.$transaction(async (tx) => {
        const order = await lockPaymentOrder(tx, match.id);
        const confirmedBy = await this.confirmingVolunteer(tx, order, actorId);
        if (
          order.order_status === OrderStatus.CANCELLED ||
          order.stock_restored_at
        ) {
          throw new ConflictException(
            'Không thể xác nhận thanh toán cho đơn đã hủy.',
          );
        }
        if (order.payment_status === payment_status.SUCCESS)
          return { ok: true };
        if (
          order.payment_status !== payment_status.PENDING ||
          order.grand_total_vnd <= 0
        ) {
          throw new BadRequestException(
            'Đơn hàng hiện không thể xác nhận thanh toán.',
          );
        }

        await this.recordPayment(
          tx,
          order,
          { id: actorId, name: confirmedBy },
          input,
        );
        return { ok: true };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Mã giao dịch đã được dùng cho một đơn hàng.',
        );
      }
      throw error;
    }
  }

  private async confirmingVolunteer(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      team_id: string | null;
      seller_user_id: string | null;
    },
    actorId: string,
  ) {
    const deny = () =>
      new NotFoundException('Không tìm thấy đơn hàng của bạn.');
    if (!order.team_id) throw deny();

    const receiver =
      order.seller_user_id ??
      (await tx.warehouse_batch_orders.findUnique({
        where: { order_id: order.id },
        select: {
          volunteer_id: true,
          recipient_id: true,
          handed_over_at: true,
          batch: { select: { workflow_version: true } },
        },
      }));
    const legacyReceiver =
      typeof receiver !== 'string' &&
      receiver?.batch.workflow_version === 1 &&
      receiver.handed_over_at
        ? receiver.recipient_id
        : null;
    const owner =
      typeof receiver === 'string'
        ? receiver
        : (receiver?.volunteer_id ?? legacyReceiver);
    if (owner !== actorId) throw deny();

    const [membership] = await tx.$queryRaw<{ full_name: string }[]>`
      SELECT u.full_name FROM team_members m
      JOIN teams t ON t.id = m.team_id
      JOIN users u ON u.id = m.user_id
      WHERE m.team_id = ${order.team_id}::uuid AND m.user_id = ${actorId}::uuid
        AND m.role IN ('STAFF', 'MANAGER', 'SHIPPER') AND t.is_active AND u.role = 'STAFF'
      FOR SHARE OF m, t, u
    `;
    if (!membership) throw deny();
    return membership.full_name;
  }

  private async recordPayment(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      code: string;
      grand_total_vnd: number;
      order_status: OrderStatus;
      payment_method: payment_method;
    },
    actor: { id: string; name: string },
    input: TeamConfirmPaymentDto,
  ) {
    const now = new Date();
    const transactionId =
      input.method === payment_method.MANUAL_TRANSFER
        ? input.transactionId?.trim() || null
        : null;
    await tx.payments.create({
      data: {
        order_id: order.id,
        amount_vnd: order.grand_total_vnd,
        method: input.method,
        status: payment_status.SUCCESS,
        transaction_id: transactionId,
        reference_code: order.code,
        paid_at: now,
        provider_payload: {
          source: 'VOLUNTEER_CONFIRMATION',
          confirmed_by_user_id: actor.id,
          confirmed_by: actor.name,
          note: input.note?.trim() || null,
        },
      },
    });
    await tx.orders.update({
      where: { id: order.id },
      data: {
        payment_status: payment_status.SUCCESS,
        payment_method:
          order.payment_method === payment_method.CASH
            ? payment_method.CASH
            : input.method,
        order_status: orderStatusAfterPayment(order.order_status),
        paid_at: now,
      },
    });
    await tx.audit_logs.create({
      data: {
        actor_user_id: actor.id,
        action: 'VOLUNTEER_CONFIRM_PAYMENT',
        entity: 'ORDER',
        entity_id: order.id,
        details: {
          code: order.code,
          amount_vnd: order.grand_total_vnd,
          method: input.method,
          transaction_id: transactionId,
        },
      },
    });
  }
}

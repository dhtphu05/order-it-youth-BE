import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, payment_status, Prisma } from '@prisma/client';

export async function lockPaymentOrder(
  tx: Prisma.TransactionClient,
  orderId: string,
) {
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const order = await tx.orders.findUnique({ where: { id: orderId } });
  if (!order) throw new NotFoundException('ORDER_NOT_FOUND');
  return order;
}

export function orderStatusAfterPayment(status: OrderStatus): OrderStatus {
  return status === OrderStatus.CREATED ? OrderStatus.PAID : status;
}

export function assertOrderNotDeleted(order: { deleted_at?: Date | null }) {
  if (order.deleted_at) {
    throw new ConflictException({
      error_code: 'ORDER_DELETED',
      message: 'Đơn hàng đã được xóa. Vui lòng liên hệ đội phụ trách.',
    });
  }
}

export async function lockPendingPaymentOrder(tx: Prisma.TransactionClient, orderId: string) {
  const order = await lockPaymentOrder(tx, orderId);
  assertOrderNotDeleted(order);
  if (order.order_status === OrderStatus.CANCELLED || order.stock_restored_at) {
    throw new BadRequestException({
      error_code: 'ORDER_CANCELLED',
      message: 'Không thể xác nhận thanh toán cho đơn đã hủy.',
    });
  }
  if (order.payment_status !== payment_status.PENDING) {
    throw new BadRequestException({
      error_code: 'ORDER_NOT_PENDING',
      message: 'Đơn hàng đã được xử lý thanh toán.',
    });
  }
  return order;
}

import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  OrderStatus,
  payment_status,
  Prisma,
  shipment_status,
} from '@prisma/client';
import { lockPaymentOrder } from '../../orders/helpers/lock-payment-order.helper';
import { releaseCentralStock } from '../warehouse/team-warehouse-stock';
import { expandOrderItems } from '../warehouse/warehouse-pick-list';

export const orderDeletionContext = {
  payments: { select: { status: true, paid_at: true } },
  shipment: { select: { status: true, delivered_at: true } },
  warehouse_batch_order: { select: { id: true } },
} satisfies Prisma.ordersInclude;

type OrderDeletionContext = Prisma.ordersGetPayload<{
  include: typeof orderDeletionContext;
}>;

export async function orderDeletionBlocker(
  tx: Prisma.TransactionClient,
  order: OrderDeletionContext,
): Promise<string | null> {
  if (order.deleted_at) return 'Đơn hàng đã được xóa.';
  if (
    order.paid_at ||
    order.payment_status === payment_status.SUCCESS ||
    order.payment_status === payment_status.REFUNDED ||
    order.payments.some(
      ({ status, paid_at }) =>
        paid_at ||
        status === payment_status.SUCCESS ||
        status === payment_status.REFUNDED,
    )
  ) {
    return 'Đơn đã có giao dịch thanh toán và cần được giữ lại để đối soát.';
  }
  if (order.warehouse_batch_order) {
    return 'Đơn đã vào đợt bàn giao kho và cần được giữ lại để đối soát.';
  }
  if (
    order.fulfilled_at ||
    order.delivery_failed_at ||
    order.delivery_attempts > 0 ||
    order.shipment?.delivered_at ||
    (order.shipment &&
      order.shipment.status !== shipment_status.PENDING &&
      order.shipment.status !== shipment_status.ASSIGNED)
  ) {
    return 'Đơn đã được đưa đi giao và cần được giữ lại để theo dõi hàng.';
  }
  if (
    order.order_status !== OrderStatus.CREATED &&
    order.order_status !== OrderStatus.CANCELLED
  ) {
    return 'Chỉ có thể xóa đơn mới hoặc đã hủy.';
  }

  const bankReceipt = await tx.bank_transactions.findFirst({
    where: { matched_order_code: order.code, amount_vnd: { gt: 0 } },
    select: { id: true },
  });
  return bankReceipt
    ? 'Đơn đã có giao dịch ngân hàng và cần được giữ lại để đối soát.'
    : null;
}

async function restoreReservedStock(
  tx: Prisma.TransactionClient,
  order: OrderDeletionContext,
) {
  if (order.stock_restored_at) {
    return {
      status: 'ALREADY_RESTORED',
      quantities: new Map<string, number>(),
    };
  }

  // Checkout commits the order code and stock reservation in the same transaction.
  const checkout = await tx.idempotency_keys.findFirst({
    where: { order_code: order.code },
    select: { id: true },
  });
  if (!checkout) {
    return {
      status: 'NO_CHECKOUT_RECORD',
      quantities: new Map<string, number>(),
    };
  }

  const items = await tx.order_items.findMany({
    where: { order_id: order.id },
  });
  const stockError = () =>
    new ConflictException({
      error_code: 'ORDER_STOCK_REVIEW_REQUIRED',
      message:
        'Không xác minh được số lượng hàng đã giữ. Cần rà lại tồn kho của đơn trước khi xóa.',
    });
  if (
    items.some(
      ({ quantity, variant_id, combo_id }) =>
        !Number.isSafeInteger(quantity) ||
        quantity <= 0 ||
        Boolean(variant_id) === Boolean(combo_id),
    )
  )
    throw stockError();
  const lines = expandOrderItems(items, new Map());
  const quantities = new Map<string, number>();
  for (const { key, quantity } of lines) {
    if (
      !key.startsWith('variant:') ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      quantity > 2147483647
    ) {
      throw stockError();
    }
    quantities.set(key.slice('variant:'.length), quantity);
  }

  const variants = await tx.product_variants.count({
    where: { id: { in: [...quantities.keys()] } },
  });
  if (!quantities.size || variants !== quantities.size) throw stockError();
  await releaseCentralStock(
    tx,
    quantities,
    `Hoàn tồn khi xóa đơn ${order.code}`,
  );
  return { status: 'RESTORED', quantities };
}

export async function archiveOrder(
  tx: Prisma.TransactionClient,
  id: string,
  adminId: string,
) {
  const actors = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM users WHERE id = ${adminId}::uuid AND role = 'ADMIN' FOR SHARE
  `;
  if (!actors.length)
    throw new ForbiddenException('Chỉ quản trị viên được xóa đơn.');

  const locked = await lockPaymentOrder(tx, id);
  if (locked.deleted_at) return { id, deleted_at: locked.deleted_at };

  const order = await tx.orders.findUniqueOrThrow({
    where: { id },
    include: orderDeletionContext,
  });
  const blocker = await orderDeletionBlocker(tx, order);
  if (blocker)
    throw new ConflictException({
      error_code: 'ORDER_NOT_DELETABLE',
      message: blocker,
    });

  const now = new Date();
  const stock = await restoreReservedStock(tx, order);
  await tx.orders.update({
    where: { id },
    data: {
      deleted_at: now,
      order_status: OrderStatus.CANCELLED,
      cancelled_at: order.cancelled_at ?? now,
      cancelled_reason: order.cancelled_reason ?? 'Xóa đơn thừa',
      stock_restored_at: stock.quantities.size ? now : order.stock_restored_at,
    },
  });
  await tx.audit_logs.create({
    data: {
      actor_user_id: adminId,
      action: 'DELETE_ORDER',
      entity: 'ORDER',
      entity_id: id,
      created_at: now,
      details: {
        code: order.code,
        previous_status: order.order_status,
        stock_status: stock.status,
        restored_variants: Object.fromEntries(stock.quantities),
      },
    },
  });
  return { id, deleted_at: now };
}

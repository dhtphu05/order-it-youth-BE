import { StreamableFile } from '@nestjs/common';
import { Prisma, type payment_method, type payment_status } from '@prisma/client';
import writeExcelFile, { type Row } from 'write-excel-file/universal-single-thread';
import {
  describeOrderDelivery,
  orderDeliveryWarehouseSelection,
  type DeliveryStatus,
} from '../warehouse/warehouse-legacy-policy';
import type { WarehousePhase } from '../warehouse/team-warehouse-dto';
import type { PrismaService } from '../../prisma/prisma.service';

export const orderExcelContentType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const paymentLabels: Record<payment_status, string> = {
  PENDING: 'Chờ thanh toán',
  SUCCESS: 'Đã thanh toán',
  FAILED: 'Thanh toán thất bại',
  REFUNDED: 'Đã hoàn tiền',
};
const methodLabels: Record<payment_method, string> = {
  CASH: 'Thanh toán khi nhận hàng',
  VIETQR: 'Chuyển khoản',
  MANUAL_TRANSFER: 'Chuyển khoản',
};
const deliveryLabels: Record<DeliveryStatus, string> = {
  WAITING_HANDOVER: 'Chờ trưởng nhóm bàn giao',
  UNASSIGNED: 'Chưa phân công',
  READY: 'Sẵn sàng giao',
  IN_TRANSIT: 'Đang giao',
  FAILED: 'Giao thất bại',
  DELIVERED: 'Đã giao khách',
  CANCELLED: 'Đã hủy',
};
const pickupLabels: Partial<Record<DeliveryStatus, string>> = {
  READY: 'Sẵn sàng bàn giao',
  IN_TRANSIT: 'Đang chuẩn bị',
  FAILED: 'Bàn giao thất bại',
  DELIVERED: 'Đã bàn giao',
};
const warehouseLabels: Record<WarehousePhase, string> = {
  NOT_BATCHED: 'Chưa gom đợt',
  AT_CENTRAL: 'Chờ kho tổng giao',
  NEEDS_STOCK: 'Chờ bổ sung hàng',
  AT_LEADER: 'Trưởng nhóm đang giữ hàng',
  AT_VOLUNTEER: 'TNV đang giữ hàng',
  DELIVERED: 'Đã bàn giao cho TNV',
  CANCELLED: 'Đã hủy',
};
const dateFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'short',
});
const orderExportSelect = {
  code: true,
  full_name: true,
  phone: true,
  seller_name_snapshot: true,
  seller_user_id: true,
  seller_team_name_snapshot: true,
  created_at: true,
  deleted_at: true,
  stock_restored_at: true,
  grand_total_vnd: true,
  payment_method: true,
  payment_status: true,
  order_status: true,
  fulfillment_type: true,
  order_title: true,
  quantity: true,
  team_id: true,
  team: { select: { name: true } },
  shipment: { select: { status: true, assigned_user_id: true, assigned_name: true } },
  warehouse_batch_order: { select: orderDeliveryWarehouseSelection },
  items: { select: { title_snapshot: true, quantity: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.ordersSelect;

function text(value: string) {
  return { type: String, value };
}

export async function writeOrderExport(
  prisma: PrismaService,
  where: Prisma.ordersWhereInput,
  sortBy: 'created_at' | 'deleted_at',
): Promise<Buffer> {
  const [orders] = await prisma.$transaction(
    [prisma.orders.findMany({
      where,
      select: orderExportSelect,
      orderBy: [{ [sortBy]: 'desc' }, { id: 'desc' }],
    })],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const headings = [
    'Mã đơn', 'Khách hàng', 'Số điện thoại', 'Đội bán hàng', 'Người phụ trách',
    'Ngày tạo (giờ VN)', 'Sản phẩm', 'Thanh toán', 'Phương thức',
    'Bàn giao hàng', 'Giao khách', 'Tổng tiền (đ)',
  ];
  const rows: Row[] = [headings.map(value => ({ ...text(value), fontWeight: 'bold' }))];
  for (const order of orders) {
    const { delivery_status: delivery, warehouse_phase: warehouse } = describeOrderDelivery(order);
    const products = order.items.length
      ? order.items.map(item => `${item.title_snapshot} × ${item.quantity}`).join(', ')
      : `${order.order_title} × ${order.quantity}`;
    const pickupLabel = order.fulfillment_type === 'PICKUP_SCHOOL' ? pickupLabels[delivery] : undefined;
    rows.push([
      text(order.code),
      text(order.full_name),
      text(order.phone),
      text(order.team?.name ?? order.seller_team_name_snapshot ?? ''),
      text(order.shipment?.assigned_name?.trim() || 'Chưa phân công'),
      text(dateFormat.format(order.created_at)),
      text(products),
      text(paymentLabels[order.payment_status]),
      text(methodLabels[order.payment_method]),
      text(warehouse ? warehouseLabels[warehouse] : ''),
      text(order.deleted_at ? 'Đã xóa' : pickupLabel ?? deliveryLabels[delivery]),
      { type: Number, value: order.grand_total_vnd, format: '#,##0' },
    ]);
  }
  const workbook = await writeExcelFile(rows, {
    sheet: 'Đơn hàng',
    stickyRowsCount: 1,
    autoFilter: orders.length ? {
      from: { row: 1, column: 1 },
      to: { row: rows.length, column: headings.length },
    } : undefined,
    columns: [16, 26, 18, 22, 24, 22, 44, 22, 26, 30, 28, 18].map(width => ({ width })),
  }).toArrayBuffer();
  return Buffer.from(workbook);
}

export function orderExcelDownload(file: Buffer) {
  return new StreamableFile(file, {
    type: orderExcelContentType,
    disposition: 'attachment; filename="don-hang.xlsx"',
  });
}

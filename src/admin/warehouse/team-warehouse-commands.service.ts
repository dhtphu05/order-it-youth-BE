import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  createTeamWarehouseBatch,
  type CreateTeamWarehouseBatch,
} from './team-warehouse-command-create';
import { confirmWarehouseDelivery } from './team-warehouse-command-deliver';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';
import {
  deliveryStateChanged,
  isWarehouseDeliveryOpen,
  unbatchedDeliveryAction,
  warehouseDeliveryAction,
  warehouseDeliveryAttemptBeforeHandover,
  warehouseDispatchStatus,
  warehouseHandoverReconciliationVolunteer,
} from './team-warehouse-delivery-state';
import {
  addTeamStock,
  applyRecovery,
  auditWarehouse,
  cancelLine,
  lockMember,
  lockSupplyTeam,
  lockTeamStock,
  lockWarehouseOrders,
  paidRefusalAudit,
  paidRefusalDetails,
  paidRefusalPrefix,
  registerWarehouseRequest,
  releaseCentralStock,
  type Recovery,
} from './team-warehouse-stock';

type Transaction = Prisma.TransactionClient;
const snapshot = {
  batch: true,
  order: { include: { shipment: true } },
  lines: true,
} as const;
type Row = Prisma.warehouse_batch_ordersGetPayload<{
  include: typeof snapshot;
}>;
type SettleStock = {
  requestId: string;
  action: 'RETURN_CENTRAL' | 'WRITE_OFF_DAMAGED';
  items: { variantId: string; quantity: number }[];
};
const done = { ok: true } as const;

@Injectable()
export class TeamWarehouseCommands {
  constructor(private readonly prisma: PrismaService) {}

  create(actorId: string, input: CreateTeamWarehouseBatch) {
    return this.prisma.$transaction(
      (tx) => createTeamWarehouseBatch(tx, actorId, input),
      {
        timeout: 30000,
      },
    );
  }

  async adminDispatch(
    actorId: string,
    batchId: string,
    input: { orderIds: string[]; action: 'DISPATCH' | 'NEEDS_STOCK' | 'READY' },
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await lockWarehouseOrders(tx, input.orderIds);
        const rows = await this.rows(tx, batchId, input.orderIds);
        const owner = this.owner(rows[0]);
        await lockMember(tx, owner.team_id, owner.leader_id, true);
        const now = new Date();
        const dispatcher = await tx.users.findUniqueOrThrow({
          where: { id: actorId },
          select: { full_name: true },
        });
        const nextStatus = {
          DISPATCH: 'HANDED_OVER',
          NEEDS_STOCK: 'NEEDS_STOCK',
          READY: 'WAITING',
        }[input.action] as 'HANDED_OVER' | 'NEEDS_STOCK' | 'WAITING';
        for (const row of rows) {
          if (row.status === nextStatus) continue;
          const orderId = row.order?.id;
          if (!orderId) throw new ConflictException('Đơn đã kết thúc hoặc đã chuyển đội. Hãy kiểm tra lại.');
          if (!warehouseDispatchStatus(row)) this.assertOpen(row);
          if (
            row.status === 'HANDED_OVER' ||
            (input.action === 'DISPATCH' && row.status !== 'WAITING')
          ) {
            throw new ConflictException(
              'Đơn đã giao hoặc còn chờ bổ sung. Hãy kiểm tra lại danh sách.',
            );
          }
          if (input.action === 'DISPATCH') {
            for (const line of row.lines) {
              if (!line.central_qty) continue;
              await tx.warehouse_order_lines.update({
                where: {
                  row_id_variant_id: {
                    row_id: row.id,
                    variant_id: line.variant_id,
                  },
                },
                data: {
                  central_qty: 0,
                  leader_qty: { increment: line.central_qty },
                },
              });
            }
          }
          await tx.warehouse_batch_orders.update({
            where: { id: row.id },
            data: {
              status: nextStatus,
              ...(input.action === 'DISPATCH' && {
                handed_over_at: now,
                handed_over_by_user_id: actorId,
                handed_over_by: dispatcher.full_name,
              }),
            },
          });
          await auditWarehouse(
            tx,
            actorId,
            `TEAM_WAREHOUSE_${input.action}`,
            orderId,
            {
              batch_id: batchId,
              leader_id: owner.leader_id,
              ...(input.action === 'DISPATCH' && {
                items: row.lines
                  .filter((line) => !!line.central_qty)
                  .map((line) => ({
                    variant_id: line.variant_id,
                    quantity: line.central_qty,
                  })),
              }),
            },
          );
        }
        return done;
      },
      { timeout: 30000 },
    );
  }

  async handover(
    actorId: string,
    teamId: string,
    batchId: string,
    {
      orderIds,
      volunteerId,
      reconcileDeliveredOrderIds = [],
    }: {
      orderIds: string[];
      volunteerId: string;
      reconcileDeliveredOrderIds?: string[];
    },
  ) {
    const handoverOrders = new Set(orderIds);
    if (reconcileDeliveredOrderIds.some((id) => !handoverOrders.has(id))) {
      throw new BadRequestException(
        'Đơn đối soát phải thuộc danh sách bàn giao.',
      );
    }
    const reconciliationOrders = new Set(reconcileDeliveredOrderIds);
    return this.prisma.$transaction(
      async (tx) => {
        await lockWarehouseOrders(tx, orderIds);
        await lockSupplyTeam(tx, teamId);
        const rows = await this.rows(tx, batchId, orderIds);
        await this.assertLeader(tx, rows[0], teamId, actorId);
        const volunteer = await lockMember(tx, teamId, volunteerId);
        const now = new Date();
        for (const row of rows) {
          if (row.volunteer_id === volunteerId && row.volunteer_handed_over_at)
            continue;
          const reconciling =
            !!row.order_id && reconciliationOrders.has(row.order_id);
          if (reconciling) {
            if (warehouseHandoverReconciliationVolunteer(row) !== volunteerId) {
              throw new ConflictException(
                'Chỉ đối soát cho đúng TNV đã giao khách và khi còn đủ hàng để bàn giao.',
              );
            }
          } else {
            this.assertOpen(row);
          }
          if (
            !row.order ||
            row.volunteer_id ||
            row.status !== 'HANDED_OVER' ||
            !row.lines.length ||
            row.lines.some(
              (line) => line.quantity <= 0 || line.leader_qty !== line.quantity,
            )
          ) {
            throw new ConflictException(
              'Chỉ bàn giao đơn đủ hàng và chưa giao cho TNV khác.',
            );
          }
          for (const line of row.lines) {
            await tx.warehouse_order_lines.update({
              where: {
                row_id_variant_id: {
                  row_id: row.id,
                  variant_id: line.variant_id,
                },
              },
              data: reconciling
                ? { leader_qty: 0, customer_qty: line.leader_qty }
                : { leader_qty: 0, volunteer_qty: line.leader_qty },
            });
          }
          const orderId = row.order.id;
          if (!reconciling) {
            await this.assignHandedOverOrder(tx, row.order, volunteerId, volunteer);
          }
          await tx.warehouse_batch_orders.update({
            where: { id: row.id },
            data: {
              volunteer_id: volunteerId,
              volunteer_name: volunteer.full_name,
              volunteer_handed_over_at: now,
            },
          });
          await auditWarehouse(
            tx,
            actorId,
            'TEAM_WAREHOUSE_HANDOVER_VOLUNTEER',
            orderId,
            {
              batch_id: batchId,
              volunteer_id: volunteerId,
              volunteer_name: volunteer.full_name,
              ...(reconciling && { after_delivery: true }),
            },
          );
        }
        return done;
      },
      { timeout: 30000 },
    );
  }

  private async assignHandedOverOrder(
    tx: Transaction,
    order: NonNullable<Row['order']>,
    volunteerId: string,
    volunteer: Awaited<ReturnType<typeof lockMember>>,
  ) {
    const assignee = {
      status: 'ASSIGNED',
      assigned_user_id: volunteerId,
      assigned_name: volunteer.full_name,
      assigned_phone: volunteer.phone,
    } as const;
    await tx.shipments.upsert({
      where: { order_id: order.id },
      create: { order_id: order.id, ...assignee },
      update: {
        ...assignee,
        status: order.shipment?.status === 'IN_TRANSIT' && order.order_status !== 'DELIVERY_FAILED'
          ? 'IN_TRANSIT' : 'ASSIGNED',
      },
    });
    if (order.order_status === 'DELIVERY_FAILED') {
      await tx.orders.update({
        where: { id: order.id },
        data: {
          order_status: order.payment_status === 'SUCCESS' ? 'PAID' : 'CREATED',
        },
      });
    }
  }

  cancelBomb(
    actorId: string,
    teamId: string,
    orderId: string,
    { reason }: { reason: string },
  ) {
    return this.cancel(actorId, orderId, reason, teamId);
  }

  cancelAsAdmin(
    actorId: string,
    orderId: string,
    { reason }: { reason: string },
  ) {
    return this.cancel(actorId, orderId, reason);
  }

  private async cancel(
    actorId: string,
    orderId: string,
    reason: string,
    teamId?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.orderRow(tx, orderId);
      const owner = this.owner(row);
      await lockSupplyTeam(tx, owner.team_id);
      if (teamId) await this.assertLeader(tx, row, teamId, actorId);
      await lockTeamStock(tx, owner);
      if (row.bombed_at) return done;
      this.assertOpen(row);
      if (row.order.payment_status !== 'PENDING') {
        throw new ConflictException(
          'Chỉ hủy do khách bom khi đơn chưa thanh toán và chưa giao khách.',
        );
      }
      const now = new Date();
      const central = new Map<string, number>();
      for (const line of row.lines) {
        if (line.leader_qty)
          await addTeamStock(tx, owner, line.variant_id, line.leader_qty, 0);
        central.set(line.variant_id, line.central_qty);
        await tx.warehouse_order_lines.update({
          where: {
            row_id_variant_id: { row_id: row.id, variant_id: line.variant_id },
          },
          data: cancelLine(line),
        });
      }
      await releaseCentralStock(
        tx,
        central,
        `Hủy đơn ${row.code} do khách bom`,
      );
      await tx.orders.update({
        where: { id: orderId },
        data: {
          order_status: 'CANCELLED',
          cancelled_at: now,
          cancelled_reason: reason,
          stock_restored_at: row.lines.some((line) => !!line.central_qty)
            ? now
            : null,
        },
      });
      await tx.shipments.updateMany({
        where: { order_id: orderId },
        data: { status: 'FAILED' },
      });
      await tx.warehouse_batch_orders.update({
        where: { id: row.id },
        data: { bombed_at: now },
      });
      await auditWarehouse(tx, actorId, 'TEAM_WAREHOUSE_CANCEL_BOMB', orderId, {
        reason,
        batch_id: row.batch_id,
        volunteer_id: row.volunteer_id,
        released_central: Object.fromEntries(central),
        at_volunteer: row.lines
          .filter((line) => !!line.volunteer_qty)
          .map((line) => ({
            variant_id: line.variant_id,
            quantity: line.volunteer_qty,
          })),
      });
      return done;
    });
  }

  async reportPaidRefusal(
    actorId: string,
    teamId: string,
    orderId: string,
    reason: string,
    expectedUpdatedAt?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.orderRow(tx, orderId);
      await this.assertLeader(tx, row, teamId, actorId);
      this.assertOpen(row);
      const action = warehouseDeliveryAction(row, row.volunteer_id);
      if (row.order.payment_status !== 'SUCCESS' || !action) {
        throw new ConflictException(
          'Chỉ báo admin khi đơn đã thanh toán và TNV còn giữ hàng.',
        );
      }
      const existing = await tx.audit_logs.findFirst({
        where: {
          ...paidRefusalAudit,
          entity_id: orderId,
          details: { path: ['deliveryAttempts'], equals: row.order.delivery_attempts },
        },
        select: { details: true },
      });
      const previousReason = row.order.delivery_failed_reason;
      const escalatedReason = paidRefusalDetails(existing?.details ?? null)?.reason
        ?? (previousReason?.startsWith(paidRefusalPrefix)
          ? previousReason.slice(paidRefusalPrefix.length)
          : null);
      if (action === 'FAILED' && escalatedReason !== null) {
        if (escalatedReason === reason) return done;
        throw deliveryStateChanged();
      }
      if (
        expectedUpdatedAt &&
        row.order.updated_at.getTime() !== new Date(expectedUpdatedAt).getTime()
      ) {
        throw deliveryStateChanged();
      }
      if (!expectedUpdatedAt && escalatedReason === reason) return done;

      const deliveryAttempts =
        row.order.delivery_attempts + (action === 'FAILED' ? 0 : 1);
      await this.recordFailedDelivery(
        tx,
        orderId,
        action === 'FAILED' ? undefined : paidRefusalPrefix + reason,
      );
      await auditWarehouse(
        tx,
        actorId,
        paidRefusalAudit.action,
        orderId,
        {
          reason,
          deliveryAttempts,
          batch_id: row.batch_id,
          volunteer_id: row.volunteer_id,
        },
      );
      return done;
    });
  }

  async recover(
    actorId: string,
    teamId: string,
    orderId: string,
    { items, requestId }: { items: Recovery[]; requestId: string },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.orderRow(tx, orderId);
      await lockSupplyTeam(tx, teamId);
      const owner = await this.assertLeader(tx, row, teamId, actorId);
      if (!row.bombed_at)
        throw new ConflictException('Chỉ thu hồi từ đơn đã hủy do khách bom.');
      await lockTeamStock(tx, owner);
      const sorted = [...items].sort((a, b) =>
        a.variantId.localeCompare(b.variantId),
      );
      if (
        !(await registerWarehouseRequest(
          tx,
          `warehouse:recover:${orderId}`,
          requestId,
          sorted,
        ))
      )
        return done;
      const byVariant = new Map(
        row.lines.map((line) => [line.variant_id, line]),
      );
      if (
        !items.length ||
        new Set(items.map((item) => item.variantId)).size !== items.length
      ) {
        throw new ConflictException('Danh sách món thu hồi trống hoặc bị lặp.');
      }
      // Goods assigned to this order can already have fulfilled an unbatched delivery.
      const holdings = row.volunteer_id
        ? (await readVolunteerHoldings(tx, teamId, row.volunteer_id)).items
        : [];
      const remaining = new Map(
        holdings.map(({ variantId, balance }) => [variantId, balance]),
      );
      for (const item of sorted) {
        const line = byVariant.get(item.variantId);
        if (
          !line ||
          !Number.isInteger(item.good) ||
          item.good < 0 ||
          !Number.isInteger(item.damaged) ||
          item.damaged < 0
        ) {
          throw new ConflictException(
            'Món hoặc số lượng thu hồi không hợp lệ.',
          );
        }
        await tx.warehouse_order_lines.update({
          where: {
            row_id_variant_id: { row_id: row.id, variant_id: line.variant_id },
          },
          data: applyRecovery(
            Math.min(line.volunteer_qty, remaining.get(item.variantId) ?? 0),
            item,
          ),
        });
        await addTeamStock(tx, owner, item.variantId, item.good, item.damaged);
      }
      await auditWarehouse(tx, actorId, 'TEAM_WAREHOUSE_RECOVER', orderId, {
        batch_id: row.batch_id,
        volunteer_id: row.volunteer_id,
        request_id: requestId,
        items: sorted,
      });
      return done;
    });
  }

  async reportDeliveryFailure(
    actorId: string,
    teamId: string,
    orderId: string,
    {
      reason,
      expectedDeliveryAttempts,
    }: { reason: string; expectedDeliveryAttempts: number },
  ) {
    if (reason.startsWith(paidRefusalPrefix)) {
      throw new BadRequestException(
        'Vui lòng nhập lý do giao thất bại, không kèm nhãn hệ thống.',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const { order, action, batchId } = await this.deliveryAttemptOrder(
        tx,
        actorId,
        teamId,
        orderId,
      );
      const deliveryAttempts = order.delivery_attempts;
      if (
        action === 'FAILED' &&
        deliveryAttempts === expectedDeliveryAttempts + 1 &&
        order.delivery_failed_reason === reason
      ) {
        return done;
      }
      if (action !== 'READY' || deliveryAttempts !== expectedDeliveryAttempts) {
        throw deliveryStateChanged();
      }
      await this.recordFailedDelivery(tx, orderId, reason);
      await auditWarehouse(
        tx,
        actorId,
        'TEAM_WAREHOUSE_DELIVERY_FAILED',
        orderId,
        {
          reason,
          deliveryAttempts: deliveryAttempts + 1,
          batch_id: batchId,
          ...(batchId === null && { team_id: teamId }),
          volunteer_id: actorId,
        },
      );
      return done;
    });
  }

  async retryDelivery(
    actorId: string,
    teamId: string,
    orderId: string,
    expectedDeliveryAttempts: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { order, action, batchId } = await this.deliveryAttemptOrder(
        tx,
        actorId,
        teamId,
        orderId,
      );
      const deliveryAttempts = order.delivery_attempts;
      if (deliveryAttempts !== expectedDeliveryAttempts)
        throw deliveryStateChanged();
      if (
        action === 'READY' &&
        deliveryAttempts > 0 &&
        order.delivery_failed_at
      )
        return done;
      if (action !== 'FAILED') throw deliveryStateChanged();
      await tx.orders.update({
        where: { id: orderId },
        data: {
          order_status:
            order.payment_status === 'SUCCESS' ? 'PAID' : 'CREATED',
        },
      });
      await tx.shipments.update({
        where: { order_id: orderId },
        data: { status: 'ASSIGNED' },
      });
      await auditWarehouse(
        tx,
        actorId,
        'TEAM_WAREHOUSE_DELIVERY_RETRY',
        orderId,
        {
          deliveryAttempts,
          batch_id: batchId,
          ...(batchId === null && { team_id: teamId }),
          volunteer_id: actorId,
        },
      );
      return done;
    });
  }

  private async recordFailedDelivery(
    tx: Transaction,
    orderId: string,
    reason?: string,
  ) {
    await tx.orders.update({
      where: { id: orderId },
      data: {
        order_status: 'DELIVERY_FAILED',
        ...(reason !== undefined && {
          delivery_failed_at: new Date(),
          delivery_attempts: { increment: 1 },
          delivery_failed_reason: reason,
        }),
      },
    });
    await tx.shipments.update({
      where: { order_id: orderId },
      data: { status: 'FAILED' },
    });
  }

  async delivered(
    actorId: string,
    teamId: string,
    orderId: string,
    expectedDeliveryAttempts?: number,
    allowUnrecordedHandover = false,
  ) {
    return this.prisma.$transaction((tx) =>
      confirmWarehouseDelivery(tx, {
        actorId,
        teamId,
        orderId,
        expectedDeliveryAttempts,
        allowUnrecordedHandover,
      }),
    );
  }

  async settle(
    actorId: string,
    teamId: string,
    leaderId: string,
    input: SettleStock,
  ) {
    const owner = { team_id: teamId, leader_id: leaderId };
    return this.prisma.$transaction(async (tx) => {
      await lockSupplyTeam(tx, teamId);
      await lockTeamStock(tx, owner);
      const items = [...input.items].sort((a, b) =>
        a.variantId.localeCompare(b.variantId),
      );
      if (
        !(await registerWarehouseRequest(
          tx,
          `warehouse:settle:${teamId}:${leaderId}`,
          input.requestId,
          {
            action: input.action,
            items,
          },
        ))
      )
        return done;
      if (
        !items.length ||
        new Set(items.map((item) => item.variantId)).size !== items.length
      ) {
        throw new ConflictException('Danh sách món trống hoặc bị lặp.');
      }
      const stockField =
        input.action === 'RETURN_CENTRAL' ? 'good_qty' : 'damaged_qty';
      for (const item of items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1) {
          throw new ConflictException('Số lượng xử lý hàng không hợp lệ.');
        }
        const changed = await tx.warehouse_team_stock.updateMany({
          where: {
            ...owner,
            variant_id: item.variantId,
            [stockField]: { gte: item.quantity },
          },
          data: { [stockField]: { decrement: item.quantity } },
        });
        if (!changed.count)
          throw new ConflictException(
            'Số lượng tồn của trưởng nhóm đã thay đổi.',
          );
      }
      if (input.action === 'RETURN_CENTRAL') {
        await releaseCentralStock(
          tx,
          new Map(items.map((item) => [item.variantId, item.quantity])),
          `Kho tổng nhận lại hàng từ trưởng nhóm ${leaderId}`,
        );
      }
      await auditWarehouse(
        tx,
        actorId,
        `TEAM_WAREHOUSE_${input.action}`,
        teamId,
        {
          leader_id: leaderId,
          request_id: input.requestId,
          items,
        },
        'WAREHOUSE_TEAM_STOCK',
      );
      return done;
    });
  }

  private async rows(tx: Transaction, batchId: string, orderIds: string[]) {
    const rows = await tx.warehouse_batch_orders.findMany({
      where: {
        batch_id: batchId,
        order_id: { in: orderIds },
        batch: { workflow_version: 2 },
      },
      include: snapshot,
      orderBy: { order_id: 'asc' },
    });
    if (!rows.length || rows.length !== orderIds.length) {
      throw new NotFoundException(
        'Có đơn không thuộc đợt của trưởng nhóm này.',
      );
    }
    return rows;
  }

  private async lockedWarehouseOrder(tx: Transaction, orderId: string) {
    await lockWarehouseOrders(tx, [orderId]);
    return tx.warehouse_batch_orders.findUnique({
      where: { order_id: orderId },
      include: snapshot,
    });
  }

  private async orderRow(tx: Transaction, orderId: string) {
    const row = await this.lockedWarehouseOrder(tx, orderId);
    if (!row || row.batch.workflow_version !== 2) {
      throw new NotFoundException('Đơn chưa thuộc đợt của trưởng nhóm.');
    }
    return row;
  }

  private async deliveryAttemptOrder(
    tx: Transaction,
    actorId: string,
    teamId: string,
    orderId: string,
  ) {
    const row = await this.lockedWarehouseOrder(tx, orderId);
    if (!row) {
      const order = await tx.orders.findUnique({
        where: { id: orderId },
        include: { shipment: true },
      });
      if (!order || !(order.seller_user_id || order.seller_name_snapshot)) {
        throw new NotFoundException('Không tìm thấy đơn TNV có thể cập nhật.');
      }
      if (
        order.team_id !== teamId ||
        order.shipment?.assigned_user_id !== actorId
      ) {
        throw new ForbiddenException(
          'Bạn chỉ cập nhật giao khách cho đơn được giao cho mình.',
        );
      }
      await lockMember(tx, teamId, actorId);
      return {
        order,
        action: unbatchedDeliveryAction(order, actorId),
        batchId: null,
      };
    }
    if (row.batch.workflow_version !== 2) {
      throw new NotFoundException('Đơn chưa thuộc đợt của trưởng nhóm.');
    }
    const activeAttempt = warehouseDeliveryAttemptBeforeHandover(row, row.order, actorId);
    if (
      this.owner(row).team_id !== teamId ||
      row.order?.team_id !== teamId ||
      (row.volunteer_id !== actorId && !activeAttempt)
    ) {
      throw new ForbiddenException(
        'Bạn chỉ cập nhật giao khách cho đơn đã bàn giao cho mình.',
      );
    }
    await lockMember(tx, teamId, actorId);
    this.assertOpen(row);
    return {
      order: row.order,
      action: warehouseDeliveryAction(row, actorId) ?? activeAttempt,
      batchId: row.batch_id,
    };
  }

  private owner(row: Row) {
    const { team_id, leader_id } = row.batch;
    if (!team_id || !leader_id)
      throw new ConflictException('Đợt không có trưởng nhóm nhận hàng.');
    return { team_id, leader_id };
  }

  private async assertLeader(
    tx: Transaction,
    row: Row,
    teamId: string,
    actorId: string,
  ) {
    const owner = this.owner(row);
    if (owner.team_id !== teamId || owner.leader_id !== actorId) {
      throw new ForbiddenException('Đợt hàng thuộc trưởng nhóm khác.');
    }
    await lockMember(tx, teamId, actorId, true);
    return owner;
  }

  private assertOpen(
    row: Row,
  ): asserts row is Row & { order: NonNullable<Row['order']> } {
    if (
      !row.order ||
      row.order.team_id !== row.batch.team_id ||
      !isWarehouseDeliveryOpen(row)
    ) {
      throw new ConflictException(
        'Đơn đã kết thúc hoặc đã chuyển đội. Hãy kiểm tra lại.',
      );
    }
  }
}

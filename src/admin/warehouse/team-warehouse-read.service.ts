import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  payment_status,
  Prisma,
  shipment_status,
  user_role,
  warehouse_handover_status as Status,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  searchWarehouseOrders,
  teamWarehouseCandidate,
  warehouseCandidateWhere,
} from './team-warehouse-command-create';
import type { DeliveryHistoryDto } from './team-warehouse-delivery-history.dto';
import { isCompletedWarehouseOrder } from './team-warehouse-delivery-state';
import type {
  AdminWarehouseBatchesQueryDto,
  AdminWarehousePreviewDto,
  TeamVolunteerHoldingsQueryDto,
  TeamWarehouseMineQueryDto,
  TeamWarehouseOrdersQueryDto,
  TeamWarehouseSearchDto,
  TeamWarehouseStockOrdersQueryDto,
  WarehouseCandidatesQueryDto,
  WarehousePhase,
} from './team-warehouse-dto';
import {
  aggregateWarehousePickList,
  linkedOrder,
  readUnbatchedOrder,
  readWarehouseOrder,
  summarizeWarehouseBatch,
  warehouseBatchScope,
  warehouseBatchSummarySelection,
  warehouseOrderSelection,
  warehouseVolunteerIdentity,
  warehouseVolunteerSelection,
  type SelectedWarehouseOrder,
} from './team-warehouse-read-model';
import {
  heldUnits,
  readTeamWarehouseStock,
  warehouseVariantName,
  type WarehouseStockScope,
} from './team-warehouse-read-stock';
import { paidRefusalAudit, paidRefusalDetails } from './team-warehouse-stock';
import { collectVariantIds, expandOrderItems } from './warehouse-pick-list';
import { deliveredOrdersWhere } from './warehouse-legacy-policy';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';
import {
  readActiveWarehouseTeams,
  readWarehousePreview,
} from './team-warehouse-preview';

const managerRole = 'MANAGER';
const receiverRoles = ['STAFF', managerRole];
const warehouseRoles = [...receiverRoles, 'SHIPPER'];
const v2 = { workflow_version: 2 } satisfies Prisma.warehouse_batchesWhereInput;
const sortOrders = [
  { created_at: 'desc' },
  { id: 'asc' },
] satisfies Prisma.ordersOrderByWithRelationInput[];
const sortWarehouseOrders = [
  { batch: { created_at: 'desc' } },
  { code: 'asc' },
  { id: 'asc' },
] satisfies Prisma.warehouse_batch_ordersOrderByWithRelationInput[];
const pendingStates = [OrderStatus.CANCELLED, OrderStatus.FULFILLED];
const currentOrder = {
  order_status: { notIn: pendingStates },
} satisfies Prisma.ordersWhereInput;
const cancelledOrder: Prisma.warehouse_batch_ordersWhereInput = {
  OR: [
    { bombed_at: { not: null } },
    { order: { order_status: OrderStatus.CANCELLED } },
  ],
};
const volunteerHolding = {
  volunteer_qty: { gt: 0 },
} satisfies Prisma.warehouse_order_linesWhereInput;

const deliveryHistoryKind = {
  TEAM_WAREHOUSE_DELIVERY_FAILED: 'FAILED',
  TEAM_WAREHOUSE_DELIVERY_RETRY: 'RETRY',
  TEAM_WAREHOUSE_PAID_REFUSAL: 'ESCALATED',
} as const;

type DeliveryHistoryScope = { teamId: string; actorId: string };

function teamMemberScope(teamId?: string): Prisma.team_membersWhereInput {
  return {
    team_id: teamId,
    team: { is_active: true },
    user: { role: user_role.STAFF },
  };
}

function deliveryHistoryScope({ actorId, teamId }: DeliveryHistoryScope) {
  const activeMember = { user_id: actorId, user: { role: user_role.STAFF } };
  return {
    batch: { ...v2, team_id: teamId },
    order: {
      is: {
        team_id: teamId,
        deleted_at: null,
        team: {
          is_active: true,
          members: { some: { ...activeMember, role: { in: warehouseRoles } } },
        },
      },
    },
    OR: [
      { volunteer_id: actorId },
      { order: { OR: [{ seller_user_id: actorId }, { created_by_user_id: actorId }] } },
      {
        batch: { leader_id: actorId },
        order: { team: { members: { some: { ...activeMember, role: managerRole } } } },
      },
    ],
  } satisfies Prisma.warehouse_batch_ordersWhereInput;
}

function unbatchedHistoryScope({ actorId, teamId }: DeliveryHistoryScope): Prisma.ordersWhereInput {
  const activeMember = { user_id: actorId, user: { role: user_role.STAFF } };
  return {
    team_id: teamId,
    team: {
      is_active: true,
      members: { some: { ...activeMember, role: { in: receiverRoles } } },
    },
    AND: [{ OR: [
      { shipment: { assigned_user_id: actorId } },
      { team: { members: { some: { ...activeMember, role: managerRole } } } },
    ] }],
  };
}

function pageOf({ page, limit }: { page: number; limit: number }) {
  return { skip: (page - 1) * limit, take: limit };
}

function batchWhere({ teamId, leaderId }: WarehouseStockScope) {
  return {
    ...v2,
    team_id: teamId,
    leader_id: leaderId,
  } satisfies Prisma.warehouse_batchesWhereInput;
}

function searchBatchOrders(
  q?: string,
): Prisma.warehouse_batch_ordersWhereInput {
  if (!q) return {};
  const match = { contains: q, mode: Prisma.QueryMode.insensitive };
  return {
    OR: [
      { code: match },
      { customer_name: match },
      { volunteer_name: match },
      { recipient_name: match },
      { order: searchWarehouseOrders(q) },
    ],
  };
}

function phaseFilter(
  phase?: WarehousePhase,
): Prisma.warehouse_batch_ordersWhereInput {
  if (phase === 'CANCELLED') return cancelledOrder;
  if (phase === 'DELIVERED') {
    return {
      NOT: cancelledOrder,
      OR: [
        { customer_handed_over_at: { not: null } },
        { order: { order_status: OrderStatus.FULFILLED } },
      ],
    };
  }
  if (phase === 'NOT_BATCHED') return { id: { in: [] } };
  if (!phase) return {};
  const ongoing = {
    order: currentOrder,
    bombed_at: null,
    customer_handed_over_at: null,
  };
  if (phase === 'AT_VOLUNTEER')
    return { ...ongoing, volunteer_handed_over_at: { not: null } };
  const status =
    phase === 'AT_LEADER'
      ? Status.HANDED_OVER
      : phase === 'NEEDS_STOCK'
        ? Status.NEEDS_STOCK
        : Status.WAITING;
  return { ...ongoing, status, volunteer_handed_over_at: null };
}

@Injectable()
export class TeamWarehouseReadService {
  constructor(private readonly prisma: PrismaService) {}

  async options() {
    const teams = await readActiveWarehouseTeams(this.prisma);
    return {
      teams: teams.map((team) => ({
        id: team.id,
        name: team.name,
        leaders: team.members.map(({ user }) => ({
          id: user.id,
          name: user.full_name,
        })),
      })),
    };
  }

  async access(userId: string) {
    const memberships = await this.prisma.team_members.findMany({
      where: {
        ...teamMemberScope(),
        user_id: userId,
        role: { in: warehouseRoles },
      },
      orderBy: [{ team: { name: 'asc' } }, { team_id: 'asc' }],
      select: { role: true, team: { select: { id: true, name: true } } },
    });
    return {
      teams: memberships.map(({ role, team }) => ({
        ...team,
        canManage: role === managerRole,
      })),
    };
  }

  async requireMembership(
    userId: string,
    teamId: string,
    managerOnly = false,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    const membership = await db.team_members.findFirst({
      where: {
        ...teamMemberScope(teamId),
        user_id: userId,
        role: managerOnly ? managerRole : { in: warehouseRoles },
      },
      select: { id: true },
    });
    if (!membership)
      throw new ForbiddenException(
        'Bạn không có quyền truy cập kho của đội này.',
      );
  }

  volunteerHoldings(actorId: string, { teamId, volunteerId = actorId }: TeamVolunteerHoldingsQueryDto) {
    return this.prisma.$transaction(async (tx) => {
      const isOtherVolunteer = volunteerId !== actorId;
      await this.requireMembership(actorId, teamId, isOtherVolunteer, tx);
      if (isOtherVolunteer) await this.requireMembership(volunteerId, teamId, false, tx);
      return readVolunteerHoldings(tx, teamId, volunteerId);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  preview(input: AdminWarehousePreviewDto) {
    return this.prisma.$transaction(
      (tx) => readWarehousePreview(tx, input),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async candidateVolunteers(teamId: string) {
    const orders = await this.prisma.orders.findMany({
      where: teamWarehouseCandidate(teamId),
      select: warehouseVolunteerSelection,
    });
    const names = new Map<string, string>();
    for (const order of orders) {
      const { id, name } = warehouseVolunteerIdentity(order);
      if (id && name && !names.has(id)) names.set(id, name);
    }
    const volunteers = Array.from(names, ([id, name]) => ({ id, name }));
    volunteers.sort(
      (first, second) =>
        first.name.localeCompare(second.name, 'vi') ||
        first.id.localeCompare(second.id),
    );
    return { volunteers };
  }

  async candidates(query: WarehouseCandidatesQueryDto) {
    const where = warehouseCandidateWhere(query.teamId, query);
    const [total, data] = await Promise.all([
      this.prisma.orders.count({ where }),
      this.prisma.orders.findMany({
        where,
        select: {
          id: true,
          code: true,
          full_name: true,
          payment_status: true,
          payment_method: true,
          order_status: true,
          ...warehouseVolunteerSelection,
          shipment: { select: { ...warehouseVolunteerSelection.shipment.select, status: true } },
          warehouse_batch_order: { select: { id: true } },
        },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        ...pageOf(query),
      }),
    ]);
    return {
      total,
      data: data.map((order) => ({
        id: order.id,
        code: order.code,
        customerName: order.full_name,
        volunteerName: warehouseVolunteerIdentity(order).name,
        paymentStatus: order.payment_status,
        paymentMethod: order.payment_method,
        delivered: isCompletedWarehouseOrder(order),
        legacy: order.warehouse_batch_order !== null,
      })),
    };
  }

  async batches(query: AdminWarehouseBatchesQueryDto) {
    const where = batchWhere(query);
    const [total, batches] = await Promise.all([
      this.prisma.warehouse_batches.count({ where }),
      this.prisma.warehouse_batches.findMany({
        where,
        select: warehouseBatchSummarySelection,
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        ...pageOf(query),
      }),
    ]);
    const teams = await this.prisma.teams.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              batches.flatMap((batch) =>
                batch.team_id ? [batch.team_id] : [],
              ),
            ),
          ],
        },
      },
      select: { id: true, name: true },
    });
    const names = new Map(teams.map((team) => [team.id, team.name]));
    return {
      total,
      data: batches.map((batch) =>
        summarizeWarehouseBatch(batch, names.get(batch.team_id ?? '') ?? null),
      ),
    };
  }

  async batch(id: string, scope: WarehouseStockScope = {}) {
    const batch = await this.prisma.warehouse_batches.findFirst({
      where: { id, ...batchWhere(scope) },
      select: {
        ...warehouseBatchScope,
        orders: {
          select: warehouseOrderSelection,
          orderBy: [{ code: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!batch) throw new NotFoundException('Không tìm thấy đợt bàn giao.');
    const refusals = await this.paidRefusalReasons(batch.orders);
    const orders = batch.orders.map((row) =>
      readWarehouseOrder(row, null, refusals.get(row.order_id ?? '')),
    );
    return {
      ...summarizeWarehouseBatch(batch, batch.orders[0]?.team_name ?? null),
      orders,
      pickList: aggregateWarehousePickList(orders),
    };
  }

  async members(teamId: string) {
    const members = await this.prisma.team_members.findMany({
      where: { ...teamMemberScope(teamId), role: { in: receiverRoles } },
      orderBy: [{ user: { full_name: 'asc' } }, { user_id: 'asc' }],
      select: { user: { select: { id: true, full_name: true } } },
    });
    return {
      data: members.map(({ user }) => ({ id: user.id, name: user.full_name })),
    };
  }

  stock(scope: WarehouseStockScope) {
    return readTeamWarehouseStock(this.prisma, scope);
  }

  orders(query: TeamWarehouseOrdersQueryDto, leaderId: string) {
    const filters = [searchBatchOrders(query.q), phaseFilter(query.phase)];
    if (query.paymentMethod) {
      filters.push({ order: { payment_method: query.paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] } } });
    }
    if (query.pendingRecovery) {
      filters.push(cancelledOrder, { lines: { some: volunteerHolding } });
    }
    return this.listOrders(query, {
      batch: batchWhere({ teamId: query.teamId, leaderId }),
      volunteer_id: query.volunteerId,
      AND: filters,
    });
  }

  heldOrders(query: TeamWarehouseStockOrdersQueryDto, leaderId: string) {
    return this.listOrders(query, {
      batch: batchWhere({ teamId: query.teamId, leaderId }),
      lines: { some: { variant_id: query.variantId, ...heldUnits } },
      AND: [searchBatchOrders(query.q)],
    });
  }

  deliveryHistory(orderId: string, scope?: DeliveryHistoryScope): Promise<DeliveryHistoryDto> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.warehouse_batch_orders.findFirst({
        where: {
          order_id: orderId,
          ...(scope ? deliveryHistoryScope(scope) : { batch: v2 }),
        },
        select: { id: true },
      });
      if (!row) {
        const unbatched = await tx.orders.findFirst({
          where: {
            id: orderId, deleted_at: null, warehouse_batch_order: null,
            OR: [{ seller_user_id: { not: null } }, { seller_name_snapshot: { not: null } }],
            ...(scope && unbatchedHistoryScope(scope)),
          },
          select: { id: true },
        });
        if (!unbatched) throw new NotFoundException('Không tìm thấy lịch sử giao hàng.');
      }

      const events = await tx.audit_logs.findMany({
        where: { entity: 'ORDER', entity_id: orderId, action: { in: Object.keys(deliveryHistoryKind) } },
        select: {
          id: true,
          action: true,
          details: true,
          created_at: true,
          actor_user: { select: { full_name: true } },
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: 50,
      });

      return {
        data: events.toReversed().map(({ id, action, details, created_at, actor_user }) => {
          const reason = details && typeof details === 'object' && !Array.isArray(details)
            ? details.reason
            : null;
          return {
            id,
            kind: deliveryHistoryKind[action as keyof typeof deliveryHistoryKind],
            reason: typeof reason === 'string' ? reason : null,
            createdAt: created_at.toISOString(),
            actorName: actor_user?.full_name ?? null,
          };
        }),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async listOrders(
    query: TeamWarehouseSearchDto,
    where: Prisma.warehouse_batch_ordersWhereInput,
  ) {
    const [total, totals, rows] = await this.prisma.$transaction([
      this.prisma.warehouse_batch_orders.count({ where }),
      this.prisma.orders.aggregate({ where: { warehouse_batch_order: { is: where } }, _count: true, _sum: { grand_total_vnd: true } }),
      this.prisma.warehouse_batch_orders.findMany({
        where,
        select: warehouseOrderSelection,
        orderBy: sortWarehouseOrders,
        ...pageOf(query),
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const refusals = await this.paidRefusalReasons(rows);
    return {
      total,
      totalAmountVnd: totals._count === total ? totals._sum.grand_total_vnd ?? 0 : null,
      data: rows.map((row) => readWarehouseOrder(row, null, refusals.get(row.order_id ?? ''))),
    };
  }

  private async paidRefusalReasons(rows: (SelectedWarehouseOrder | null)[]) {
    const attempts = new Map<string, number>();
    for (const row of rows) {
      const order = row?.order;
      if (order?.payment_status === payment_status.SUCCESS &&
          (order.order_status === OrderStatus.DELIVERY_FAILED || order.shipment?.status === shipment_status.FAILED)) {
        attempts.set(order.id, order.delivery_attempts);
      }
    }
    const reasons = new Map<string, string>();
    if (!attempts.size) return reasons;
    const events = await this.prisma.audit_logs.findMany({
      where: { ...paidRefusalAudit, entity_id: { in: [...attempts.keys()] } },
      select: { entity_id: true, details: true },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    });
    for (const { entity_id: id, details } of events) {
      const event = paidRefusalDetails(details);
      if (id && event && event.deliveryAttempts === attempts.get(id) && !reasons.has(id)) {
        reasons.set(id, event.reason);
      }
    }
    return reasons;
  }

  async mine(query: TeamWarehouseMineQueryDto, userId: string) {
    const warehouseHolder = {
      warehouse_batch_order: { volunteer_id: userId, batch: v2 },
    } satisfies Prisma.ordersWhereInput;
    const legacyHolder = {
      warehouse_batch_order: {
        recipient_id: userId,
        status: Status.HANDED_OVER,
        batch: { workflow_version: 1 },
      },
    } satisfies Prisma.ordersWhereInput;
    const seller = { seller_user_id: userId };
    const assignedVolunteerOrder: Prisma.ordersWhereInput = {
      shipment: { assigned_user_id: userId },
      OR: [
        { seller_user_id: { not: null } },
        { seller_name_snapshot: { not: null } },
        { warehouse_batch_order: { batch: v2 } },
      ],
    };
    let visibility: Prisma.ordersWhereInput = {
      OR: [seller, warehouseHolder, legacyHolder, assignedVolunteerOrder],
    };
    if (query.focus === 'DELIVERY') {
      visibility = {
        ...assignedVolunteerOrder,
        order_status: { notIn: [...pendingStates, OrderStatus.DELIVERY_FAILED] },
        stock_restored_at: null,
        shipment: { assigned_user_id: userId, status: { in: [shipment_status.ASSIGNED, shipment_status.IN_TRANSIT] } },
        NOT: {
          warehouse_batch_order: {
            OR: [
              { bombed_at: { not: null } },
              { customer_handed_over_at: { not: null } },
            ],
          },
        },
      };
    }
    if (query.focus === 'PAYMENT') {
      visibility = {
        grand_total_vnd: { gt: 0 },
        payment_status: payment_status.PENDING,
        order_status: { not: OrderStatus.CANCELLED },
        stock_restored_at: null,
        OR: [
          seller,
          { seller_user_id: null, OR: [warehouseHolder, legacyHolder] },
        ],
      };
    }
    const where: Prisma.ordersWhereInput = {
      team_id: query.teamId,
      deleted_at: null,
      ...(query.paymentMethod && { payment_method: query.paymentMethod === 'CASH' ? 'CASH' : { in: ['VIETQR', 'MANUAL_TRANSFER'] } }),
      ...(query.focus === 'COMPLETED' && deliveredOrdersWhere),
      AND: [visibility, searchWarehouseOrders(query.q)],
    };
    const [totals, rows] = await this.prisma.$transaction([
      this.prisma.orders.aggregate({ where, _count: true, _sum: { grand_total_vnd: true } }),
      this.prisma.orders.findMany({
        where,
        select: {
          ...linkedOrder,
          items: {
            select: {
              variant_id: true,
              combo_id: true,
              title_snapshot: true,
              quantity: true,
              component_snapshot: true,
            },
          },
          warehouse_batch_order: {
            select: warehouseOrderSelection,
          },
        },
        orderBy: sortOrders,
        ...pageOf(query),
      }),
    ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const variants = await this.prisma.product_variants.findMany({
      where: {
        id: {
          in: collectVariantIds(
            rows
              .filter(
                (row) =>
                  row.warehouse_batch_order?.batch.workflow_version !== 2,
              )
              .flatMap(({ items }) => items),
          ),
        },
      },
      select: {
        id: true,
        sku: true,
        option1: true,
        option2: true,
        product: { select: { name: true } },
      },
    });
    const catalog = new Map(
      variants.map((variant) => [
        variant.id,
        { sku: variant.sku, name: warehouseVariantName(variant) },
      ]),
    );
    const refusals = await this.paidRefusalReasons(rows.map(({ warehouse_batch_order }) => warehouse_batch_order));
    return {
      total: totals._count,
      totalAmountVnd: totals._sum.grand_total_vnd ?? 0,
      data: rows.map((order) => {
        const row = order.warehouse_batch_order;
        if (row?.batch.workflow_version === 2)
          return readWarehouseOrder(row, userId, refusals.get(order.id));
        const legacyRecipient =
          row?.status === Status.HANDED_OVER
            ? { id: row.recipient_id, name: row.recipient_name }
            : null;
        const items = expandOrderItems(order.items, catalog).map(
          ({ key, name, sku, quantity }) => ({
            variantId: key.replace(/^variant:/, ''),
            name,
            sku,
            quantity,
            teamSupply: 0,
            centralRemaining: 0,
            leaderHeld: 0,
            volunteerHeld: 0,
            recoverableQty: 0,
            recoveredGood: 0,
            recoveredDamaged: 0,
            customerReceived: 0,
          }),
        );
        return readUnbatchedOrder(order, legacyRecipient, items, userId, row ?? undefined);
      }),
    };
  }
}

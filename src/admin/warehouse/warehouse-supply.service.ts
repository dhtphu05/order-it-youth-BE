import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { warehouseVariantName } from './team-warehouse-read-stock';
import {
  addTeamStock,
  auditWarehouse,
  lockMember,
  lockSupplyTeam,
  lockTeamStock,
  registerWarehouseRequest,
} from './team-warehouse-stock';
import type {
  AcceptWarehouseSupplyDto,
  CreateWarehouseSupplyPlanDto,
  HandoverWarehouseSupplyDto,
  ReceiveWarehouseSupplyDto,
  WarehouseSupplyCutoffDto,
  WarehouseSupplyQuantityDto,
  WarehouseSupplyScopeDto,
} from './warehouse-supply-dto';
import { readSupplyPreview } from './warehouse-supply-preview';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';

const done = { ok: true } as const;
const planLines = {
  lines: { orderBy: [{ name: 'asc' }, { variant_id: 'asc' }] },
} satisfies Prisma.warehouse_supply_plansInclude;
const auditEntity = 'WAREHOUSE_SUPPLY_PLAN';

function requestScope(action: string, entityId: string) {
  return `warehouse-supply:${action}:${entityId.toLowerCase()}`;
}

function supplyItems(items: WarehouseSupplyQuantityDto[], allowEmpty = false) {
  if (
    (!items.length && !allowEmpty) ||
    new Set(items.map(({ variantId }) => variantId.toLowerCase())).size !==
      items.length ||
    items.some(
      ({ quantity }) =>
        !Number.isInteger(quantity) || quantity < 1 || quantity > 2_147_483_647,
    )
  ) {
    throw new BadRequestException('Kiểm tra danh sách mặt hàng và số lượng.');
  }
  return items
    .map(({ variantId, quantity }) => ({
      variantId: variantId.toLowerCase(),
      quantity,
    }))
    .sort((a, b) => a.variantId.localeCompare(b.variantId));
}

async function returnableStock(
  tx: Prisma.TransactionClient,
  teamId: string,
  volunteerId: string,
) {
  const [pool, holdings] = await Promise.all([
    tx.warehouse_volunteer_pool.findMany({
      where: {
        team_id: teamId,
        volunteer_id: volunteerId,
        quantity: { gt: 0 },
      },
      include: {
        variant: {
          select: {
            sku: true,
            option1: true,
            option2: true,
            product: { select: { name: true } },
          },
        },
      },
    }),
    readVolunteerHoldings(tx, teamId, volunteerId),
  ]);
  const balances = new Map(
    holdings.items.map((item) => [item.variantId, item.balance]),
  );
  return pool
    .map((line) => ({
      variantId: line.variant_id,
      name: warehouseVariantName(line.variant),
      sku: line.variant.sku,
      available: Math.min(line.quantity, balances.get(line.variant_id) ?? 0),
    }))
    .filter((line) => line.available > 0)
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, 'vi') ||
        a.variantId.localeCompare(b.variantId),
    );
}

async function readPlans(
  tx: Prisma.TransactionClient,
  { teamId, leaderId }: WarehouseSupplyScopeDto,
) {
  const records = await tx.warehouse_supply_plans.findMany({
    where: { team_id: teamId, leader_id: leaderId },
    include: planLines,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
  });
  return {
    data: records.map((plan) => ({
      id: plan.id,
      name: plan.name,
      cutoff: plan.cutoff.toISOString(),
      createdAt: plan.created_at.toISOString(),
      closed: plan.closed,
      lines: plan.lines.map((line) => ({
        variantId: line.variant_id,
        name: line.name,
        sku: line.sku,
        ordered: line.ordered_qty,
        received: line.received_qty,
        accepted: line.accepted_qty,
      })),
    })),
  };
}

@Injectable()
export class WarehouseSupplyService {
  constructor(private readonly prisma: PrismaService) {}

  preview(input: WarehouseSupplyCutoffDto) {
    return this.prisma.$transaction(
      async (tx) => {
        await lockMember(tx, input.teamId, input.leaderId, true);
        return readSupplyPreview(tx, input);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 20000,
      },
    );
  }

  plans(input: WarehouseSupplyScopeDto) {
    return readPlans(this.prisma, input);
  }

  teamPlans(leaderId: string, teamId: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockMember(tx, teamId, leaderId, true);
      return readPlans(tx, { teamId, leaderId });
    });
  }

  create(
    actorId: string,
    {
      requestId: submittedRequestId,
      expectedVersion,
      name,
      ...scope
    }: CreateWarehouseSupplyPlanDto,
  ) {
    const requestId = submittedRequestId.toLowerCase();
    return this.prisma.$transaction(
      async (tx) => {
        const { teamId, leaderId, cutoff } = scope;
        await lockSupplyTeam(tx, teamId);
        await lockMember(tx, teamId, leaderId, true);
        const key = requestScope('plan', teamId);
        if (
          !(await registerWarehouseRequest(tx, key, requestId, {
            ...scope,
            name,
            expectedVersion,
          }))
        ) {
          const replay = await tx.idempotency_keys.findUniqueOrThrow({
            where: { scope_key: { scope: key, key: requestId } },
          });
          if (!replay.order_code)
            throw new ConflictException('Phiếu lấy hàng chưa được ghi nhận.');
          return { id: replay.order_code };
        }
        await lockTeamStock(tx, { team_id: teamId, leader_id: leaderId });
        const preview = await readSupplyPreview(tx, scope);
        if (preview.version !== expectedVersion) {
          throw new ConflictException(
            'Nhu cầu hoặc tồn kho đã thay đổi. Vui lòng tính lại trước khi chốt.',
          );
        }
        if (preview.invalidOrderCodes.length) {
          throw new ConflictException({
            message:
              'Có đơn thiếu thông tin mặt hàng. Vui lòng kiểm tra trước khi chốt phiếu.',
            orderCodes: preview.invalidOrderCodes,
          });
        }
        const needed = preview.lines.filter((line) => line.required > 0);
        if (!needed.length)
          throw new ConflictException('Không có mặt hàng cần lấy thêm.');
        const plan = await tx.warehouse_supply_plans.create({
          data: {
            team_id: teamId,
            leader_id: leaderId,
            name,
            cutoff: new Date(cutoff),
            snapshot: {
              ...preview,
              lines: preview.lines.map((line) => ({ ...line })),
            },
            lines: {
              create: needed.map((line) => ({
                variant_id: line.variantId,
                name: line.name,
                sku: line.sku,
                ordered_qty: line.required,
              })),
            },
          },
          select: { id: true },
        });
        await tx.idempotency_keys.update({
          where: { scope_key: { scope: key, key: requestId } },
          data: { order_code: plan.id },
        });
        await auditWarehouse(
          tx,
          actorId,
          'WAREHOUSE_SUPPLY_PLANNED',
          plan.id,
          { teamId, leaderId, cutoff },
          auditEntity,
        );
        return plan;
      },
      { timeout: 20000 },
    );
  }

  receive(actorId: string, id: string, input: ReceiveWarehouseSupplyDto) {
    const { close = false } = input;
    const requestId = input.requestId.toLowerCase();
    const items = supplyItems(input.items, close);
    return this.prisma.$transaction(
      async (tx) => {
        const owner = await tx.warehouse_supply_plans.findUnique({
          where: { id },
          select: { team_id: true },
        });
        if (!owner)
          throw new NotFoundException('Không tìm thấy phiếu lấy hàng.');
        await lockSupplyTeam(tx, owner.team_id);
        if (
          !(await registerWarehouseRequest(
            tx,
            requestScope('receive', id),
            requestId,
            { items, close },
          ))
        )
          return done;
        const plan = await tx.warehouse_supply_plans.findUniqueOrThrow({
          where: { id },
          include: planLines,
        });
        if (plan.closed)
          throw new ConflictException('Phiếu đã chốt số thực nhận.');

        for (const item of items) {
          const line = plan.lines.find(
            (line) => line.variant_id === item.variantId,
          );
          if (!line || item.quantity > line.ordered_qty - line.received_qty) {
            throw new ConflictException(
              'Số lượng thực nhận vượt phần còn thiếu trên phiếu.',
            );
          }
          await tx.warehouse_supply_lines.update({
            where: {
              plan_id_variant_id: { plan_id: id, variant_id: item.variantId },
            },
            data: { received_qty: { increment: item.quantity } },
          });
        }
        const receivedAll = plan.lines.every(
          (line) =>
            line.ordered_qty ===
            line.received_qty +
              (items.find((item) => item.variantId === line.variant_id)
                ?.quantity ?? 0),
        );
        if (close || receivedAll)
          await tx.warehouse_supply_plans.update({
            where: { id },
            data: { closed: true },
          });
        await auditWarehouse(
          tx,
          actorId,
          'WAREHOUSE_SUPPLY_RECEIVED',
          id,
          { items, closed: close || receivedAll },
          auditEntity,
        );
        return done;
      },
      { timeout: 20000 },
    );
  }

  accept(
    leaderId: string,
    teamId: string,
    id: string,
    input: AcceptWarehouseSupplyDto,
  ) {
    const requestId = input.requestId.toLowerCase();
    const items = supplyItems(input.items);
    const owner = { team_id: teamId, leader_id: leaderId };
    return this.prisma.$transaction(
      async (tx) => {
        await lockSupplyTeam(tx, teamId);
        await lockMember(tx, teamId, leaderId, true);
        const plan = await tx.warehouse_supply_plans.findFirst({
          where: { id, ...owner },
          include: planLines,
        });
        if (!plan) throw new NotFoundException('Không tìm thấy phiếu của đội.');
        if (
          !(await registerWarehouseRequest(
            tx,
            requestScope('accept', id),
            requestId,
            { items },
          ))
        )
          return done;
        await lockTeamStock(tx, owner);

        for (const item of items) {
          const line = plan.lines.find(
            (line) => line.variant_id === item.variantId,
          );
          if (!line || item.quantity > line.received_qty - line.accepted_qty) {
            throw new ConflictException(
              'Số lượng nhận vượt phần hàng kho tổng đã xác nhận.',
            );
          }
          await addTeamStock(tx, owner, item.variantId, item.quantity, 0);
          await tx.warehouse_supply_lines.update({
            where: {
              plan_id_variant_id: { plan_id: id, variant_id: item.variantId },
            },
            data: { accepted_qty: { increment: item.quantity } },
          });
        }
        await auditWarehouse(
          tx,
          leaderId,
          'WAREHOUSE_SUPPLY_ACCEPTED',
          id,
          { items },
          auditEntity,
        );
        return done;
      },
      { timeout: 20000 },
    );
  }

  stock(leaderId: string, teamId: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockMember(tx, teamId, leaderId, true);
      const stock = await tx.warehouse_team_stock.findMany({
        where: { team_id: teamId, leader_id: leaderId, good_qty: { gt: 0 } },
        include: {
          variant: {
            select: {
              sku: true,
              option1: true,
              option2: true,
              product: { select: { name: true } },
            },
          },
        },
      });
      return {
        data: stock
          .map((line) => ({
            variantId: line.variant_id,
            name: warehouseVariantName(line.variant),
            sku: line.variant.sku,
            available: line.good_qty,
          }))
          .sort(
            (a, b) =>
              a.name.localeCompare(b.name, 'vi') ||
              a.variantId.localeCompare(b.variantId),
          ),
      };
    });
  }

  handover(
    leaderId: string,
    teamId: string,
    input: HandoverWarehouseSupplyDto,
  ) {
    const volunteerId = input.volunteerId.toLowerCase();
    const requestId = input.requestId.toLowerCase();
    const items = supplyItems(input.items);
    const owner = { team_id: teamId, leader_id: leaderId };
    return this.prisma.$transaction(
      async (tx) => {
        await lockSupplyTeam(tx, teamId);
        await lockMember(tx, teamId, leaderId, true);
        await lockMember(tx, teamId, volunteerId);
        const key = requestScope('handover', teamId);
        if (
          !(await registerWarehouseRequest(tx, key, requestId, {
            leaderId,
            volunteerId,
            items,
          }))
        )
          return done;
        await lockTeamStock(tx, owner);

        for (const { variantId, quantity } of items) {
          const moved = await tx.warehouse_team_stock.updateMany({
            where: {
              ...owner,
              variant_id: variantId,
              good_qty: { gte: quantity },
            },
            data: { good_qty: { decrement: quantity } },
          });
          if (!moved.count)
            throw new ConflictException(
              'Kho đội còn ít hàng hơn số lượng bàn giao.',
            );
          const holding = {
            team_id: teamId,
            volunteer_id: volunteerId,
            variant_id: variantId,
          };
          await tx.warehouse_volunteer_pool.upsert({
            where: { team_id_volunteer_id_variant_id: holding },
            create: { ...holding, quantity },
            update: { quantity: { increment: quantity } },
          });
        }
        await auditWarehouse(
          tx,
          leaderId,
          'WAREHOUSE_SUPPLY_HANDED_TO_VOLUNTEER',
          volunteerId,
          { teamId, items },
          'WAREHOUSE_VOLUNTEER',
        );
        return done;
      },
      { timeout: 20000 },
    );
  }

  volunteerStock(leaderId: string, teamId: string, volunteerId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        await lockMember(tx, teamId, leaderId, true);
        await lockMember(tx, teamId, volunteerId);
        return { data: await returnableStock(tx, teamId, volunteerId) };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 20000,
      },
    );
  }

  returnStock(
    leaderId: string,
    teamId: string,
    input: HandoverWarehouseSupplyDto,
  ) {
    const volunteerId = input.volunteerId.toLowerCase();
    const requestId = input.requestId.toLowerCase();
    const items = supplyItems(input.items);
    const owner = { team_id: teamId, leader_id: leaderId };
    return this.prisma.$transaction(
      async (tx) => {
        await lockSupplyTeam(tx, teamId);
        await lockMember(tx, teamId, leaderId, true);
        await lockMember(tx, teamId, volunteerId);
        const key = requestScope('return', teamId);
        if (
          !(await registerWarehouseRequest(tx, key, requestId, {
            leaderId,
            volunteerId,
            items,
          }))
        )
          return done;
        await lockTeamStock(tx, owner);

        const available = new Map(
          (await returnableStock(tx, teamId, volunteerId)).map((line) => [
            line.variantId,
            line.available,
          ]),
        );
        for (const { variantId, quantity } of items) {
          if (quantity > (available.get(variantId) ?? 0)) {
            throw new ConflictException(
              'Số lượng thu hồi vượt quá hàng dùng được TNV đang giữ.',
            );
          }
          await tx.warehouse_volunteer_pool.update({
            where: {
              team_id_volunteer_id_variant_id: {
                team_id: teamId,
                volunteer_id: volunteerId,
                variant_id: variantId,
              },
            },
            data: { quantity: { decrement: quantity } },
          });
          await addTeamStock(tx, owner, variantId, quantity, 0);
        }
        await auditWarehouse(
          tx,
          leaderId,
          'WAREHOUSE_SUPPLY_RETURNED',
          volunteerId,
          { teamId, items },
          'WAREHOUSE_VOLUNTEER',
        );
        return done;
      },
      { timeout: 20000 },
    );
  }
}

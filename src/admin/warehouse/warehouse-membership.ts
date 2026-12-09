import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';

type OwnerScope = { teamId?: string; userId?: string; leaderOnly?: boolean };

function findOpenSupplyLine(tx: Prisma.TransactionClient, scope: OwnerScope) {
  const { received_qty, accepted_qty } = tx.warehouse_supply_lines.fields;
  return tx.warehouse_supply_lines.findFirst({
    where: {
      plan: { team_id: scope.teamId, leader_id: scope.userId },
      OR: [
        { plan: { closed: false }, ordered_qty: { gt: received_qty } },
        { received_qty: { gt: accepted_qty } },
      ],
    },
    select: { plan_id: true },
  });
}

async function hasPooledStock(tx: Prisma.TransactionClient, scope: OwnerScope) {
  const owners = await tx.warehouse_volunteer_pool.findMany({
    where: {
      team_id: scope.teamId,
      volunteer_id: scope.userId,
      quantity: { gt: 0 },
    },
    distinct: ['team_id', 'volunteer_id'],
    select: { team_id: true, volunteer_id: true },
  });
  for (const owner of owners) {
    const stock = await readVolunteerHoldings(tx, owner.team_id, owner.volunteer_id);
    if (stock.heldQuantity > 0) return true;
  }
  return false;
}

export async function assertNoWarehouseHoldings(
  tx: Prisma.TransactionClient,
  scope: OwnerScope,
) {
  const atLeader = {
    OR: [
      { central_qty: { gt: 0 } },
      { leader_qty: { gt: 0 } },
      { volunteer_qty: { gt: 0 } },
    ],
  };
  const ownerFilter: Prisma.warehouse_batch_ordersWhereInput[] = [
    { batch: { leader_id: scope.userId }, lines: { some: atLeader } },
  ];
  if (!scope.leaderOnly) {
    ownerFilter.push({
      volunteer_id: scope.userId,
      lines: { some: { volunteer_qty: { gt: 0 } } },
    });
  }

  const work = await tx.warehouse_batch_orders.findFirst({
    where: {
      batch: { workflow_version: 2, team_id: scope.teamId },
      ...(scope.userId ? { OR: ownerFilter } : { lines: { some: atLeader } }),
    },
    select: { id: true },
  });
  const stock = work
    ? null
    : await tx.warehouse_team_stock.findFirst({
        where: {
          team_id: scope.teamId,
          leader_id: scope.userId,
          OR: [{ good_qty: { gt: 0 } }, { damaged_qty: { gt: 0 } }],
        },
        select: { variant_id: true },
      });
  if (
    work ||
    stock ||
    (await findOpenSupplyLine(tx, scope)) ||
    (!scope.leaderOnly && (await hasPooledStock(tx, scope)))
  ) {
    throw new ConflictException({
      error_code: 'WAREHOUSE_HOLDINGS_OPEN',
      message:
        'Còn hàng cần bàn giao hoặc đối soát trong kho. Hãy xử lý hàng trước khi đổi quyền.',
    });
  }
}

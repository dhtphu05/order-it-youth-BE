import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export async function assertNoWarehouseHoldings(
  tx: Prisma.TransactionClient,
  scope: { teamId?: string; userId?: string; leaderOnly?: boolean },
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
  if (work || stock) {
    throw new ConflictException({
      error_code: 'WAREHOUSE_HOLDINGS_OPEN',
      message:
        'Còn hàng cần bàn giao hoặc đối soát trong kho. Hãy xử lý hàng trước khi đổi quyền.',
    });
  }
}

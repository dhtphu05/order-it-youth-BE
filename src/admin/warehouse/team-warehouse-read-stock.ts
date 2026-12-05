import { OrderStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';

export const heldUnits: Prisma.warehouse_order_linesWhereInput = {
  OR: [{ leader_qty: { gt: 0 } }, { volunteer_qty: { gt: 0 } }],
};

const variantLabel = {
  sku: true,
  option1: true,
  option2: true,
  product: { select: { name: true } },
} satisfies Prisma.product_variantsSelect;

export function warehouseVariantName(
  variant: Prisma.product_variantsGetPayload<{ select: typeof variantLabel }>,
) {
  return [variant.product.name, variant.option1, variant.option2]
    .filter(Boolean)
    .join(' ');
}

export type WarehouseStockScope = { teamId?: string; leaderId?: string };

export type StockLine = {
  teamId: string;
  teamName: string;
  leaderId: string;
  leaderName: string;
  variantId: string;
  name: string;
  sku: string | null;
  atLeader: number;
  available: number;
  atVolunteer: number;
  pendingRecovery: number;
  damaged: number;
};

export async function readTeamWarehouseStock(
  prisma: PrismaService,
  { teamId, leaderId }: WarehouseStockScope,
) {
  const scope = { team_id: teamId, leader_id: leaderId };
  const [held, surplus] = await prisma.$transaction(
    [
      prisma.warehouse_order_lines.findMany({
        where: {
          ...heldUnits,
          row: { batch: { workflow_version: 2, ...scope } },
        },
        select: {
          variant_id: true,
          name: true,
          sku: true,
          leader_qty: true,
          volunteer_qty: true,
          row: {
            select: {
              team_name: true,
              bombed_at: true,
              order: { select: { order_status: true } },
              batch: {
                select: { team_id: true, leader_id: true, leader_name: true },
              },
            },
          },
        },
      }),
      prisma.warehouse_team_stock.findMany({
        where: {
          ...scope,
          OR: [{ good_qty: { gt: 0 } }, { damaged_qty: { gt: 0 } }],
        },
        include: { variant: { select: variantLabel } },
      }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const [teams, leaders] = await Promise.all([
    prisma.teams.findMany({
      where: {
        id: { in: [...new Set(surplus.map((stock) => stock.team_id))] },
      },
      select: { id: true, name: true },
    }),
    prisma.users.findMany({
      where: {
        id: { in: [...new Set(surplus.map((stock) => stock.leader_id))] },
      },
      select: { id: true, full_name: true },
    }),
  ]);
  const teamNames = new Map(teams.map((team) => [team.id, team.name]));
  const leaderNames = new Map(
    leaders.map((leader) => [leader.id, leader.full_name]),
  );
  const totals = new Map<string, StockLine>();
  type StockIdentity = Pick<
    StockLine,
    | 'teamId'
    | 'teamName'
    | 'leaderId'
    | 'leaderName'
    | 'variantId'
    | 'name'
    | 'sku'
  >;

  function addStock(
    identity: StockIdentity,
    changes: Partial<
      Pick<
        StockLine,
        'atLeader' | 'available' | 'atVolunteer' | 'pendingRecovery' | 'damaged'
      >
    >,
  ) {
    const key = `${identity.teamId}/${identity.leaderId}/${identity.variantId}`;
    const current = totals.get(key);
    totals.set(key, {
      ...identity,
      atLeader: (current?.atLeader ?? 0) + (changes.atLeader ?? 0),
      available: (current?.available ?? 0) + (changes.available ?? 0),
      atVolunteer: (current?.atVolunteer ?? 0) + (changes.atVolunteer ?? 0),
      pendingRecovery:
        (current?.pendingRecovery ?? 0) + (changes.pendingRecovery ?? 0),
      damaged: (current?.damaged ?? 0) + (changes.damaged ?? 0),
    });
  }

  for (const line of held) {
    const { batch, team_name, bombed_at, order } = line.row;
    if (!batch.team_id || !batch.leader_id) continue;
    addStock(
      {
        teamId: batch.team_id,
        teamName: team_name ?? 'Đội bán hàng',
        leaderId: batch.leader_id,
        leaderName: batch.leader_name ?? 'Trưởng nhóm',
        variantId: line.variant_id,
        name: line.name,
        sku: line.sku,
      },
      {
        atLeader: line.leader_qty,
        atVolunteer: line.volunteer_qty,
        pendingRecovery:
          bombed_at || order?.order_status === OrderStatus.CANCELLED
            ? line.volunteer_qty
            : 0,
      },
    );
  }
  for (const line of surplus) {
    addStock(
      {
        teamId: line.team_id,
        teamName: teamNames.get(line.team_id) ?? 'Đội bán hàng',
        leaderId: line.leader_id,
        leaderName: leaderNames.get(line.leader_id) ?? 'Trưởng nhóm',
        variantId: line.variant_id,
        name: warehouseVariantName(line.variant),
        sku: line.variant.sku,
      },
      { available: line.good_qty, damaged: line.damaged_qty },
    );
  }
  return {
    data: [...totals.values()].sort(
      (a, b) =>
        a.teamName.localeCompare(b.teamName, 'vi') ||
        a.leaderName.localeCompare(b.leaderName, 'vi') ||
        a.name.localeCompare(b.name, 'vi'),
    ),
  };
}

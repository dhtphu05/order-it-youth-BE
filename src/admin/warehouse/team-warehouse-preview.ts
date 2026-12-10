import { BadRequestException } from '@nestjs/common';
import { Prisma, payment_status, user_role } from '@prisma/client';
import {
  accountedBatchOrderCodes,
  teamWarehouseCandidate,
  warehouseOrderCreatedAtFilter,
} from './team-warehouse-command-create';
import type { AdminWarehousePreviewDto } from './team-warehouse-dto';
import { warehouseVariantName } from './team-warehouse-read-stock';
import { allocationForLine } from './team-warehouse-stock';
import {
  collectVariantIds,
  expandOrderItems,
  resolveVariantPickLines,
} from './warehouse-pick-list';

type PreviewLine = {
  variantId: string;
  name: string;
  sku: string;
  quantity: number;
  teamSupply: number;
  centralRequired: number;
};

type PreviewTeam = {
  teamId: string;
  teamName: string;
  leaderId: string | null;
  leaderName: string | null;
  totalOrders: number;
  paidOrders: number;
  pendingOrders: number;
  items: PreviewLine[];
  invalidOrderCodes: string[];
};

export function readActiveWarehouseTeams(
  tx: Prisma.TransactionClient,
  teamId?: string,
) {
  return tx.teams.findMany({
    where: { is_active: true, id: teamId },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      members: {
        where: { role: 'MANAGER', user: { role: user_role.STAFF } },
        orderBy: [{ user: { full_name: 'asc' } }, { user_id: 'asc' }],
        select: { user: { select: { id: true, full_name: true } } },
      },
    },
  });
}

function orderedLines(lines: Map<string, PreviewLine>) {
  return [...lines.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name, 'vi') ||
      a.variantId.localeCompare(b.variantId),
  );
}

function addLine(lines: Map<string, PreviewLine>, line: PreviewLine) {
  const previous = lines.get(line.variantId);
  lines.set(line.variantId, {
    ...line,
    quantity: line.quantity + (previous?.quantity ?? 0),
    teamSupply: line.teamSupply + (previous?.teamSupply ?? 0),
    centralRequired: line.centralRequired + (previous?.centralRequired ?? 0),
  });
}

export async function readWarehousePreview(
  tx: Prisma.TransactionClient,
  input: AdminWarehousePreviewDto,
) {
  const createdAt = warehouseOrderCreatedAtFilter(input);
  const teams = await readActiveWarehouseTeams(tx, input.teamId?.toLowerCase());
  if (input.teamId && !teams.length) {
    throw new BadRequestException('Đội bán hàng không còn hoạt động.');
  }
  const teamsById = new Map(teams.map((team) => [team.id, team]));
  const selected = new Map<string, string>();
  for (const choice of input.leaders ?? []) {
    const teamId = choice.teamId.toLowerCase();
    const leaderId = choice.leaderId.toLowerCase();
    if (selected.has(teamId)) {
      throw new BadRequestException('Chỉ chọn một trưởng nhóm cho mỗi đội.');
    }
    if (
      !teamsById.get(teamId)?.members.some(({ user }) => user.id === leaderId)
    ) {
      throw new BadRequestException(
        'Trưởng nhóm đã chọn không còn thuộc đội trong phạm vi xem trước.',
      );
    }
    selected.set(teamId, leaderId);
  }

  const preview = {
    computedAt: new Date().toISOString(),
    totalOrders: 0,
    paidOrders: 0,
    pendingOrders: 0,
    items: [] as PreviewLine[],
    teams: [] as PreviewTeam[],
  };
  if (!teams.length) return preview;

  const summaries = new Map(
    teams.map((team) => {
      const selectedId = selected.get(team.id);
      const leader =
        team.members.find(({ user }) => user.id === selectedId)?.user ??
        (team.members.length === 1 ? team.members[0].user : null);
      const summary: PreviewTeam = {
        teamId: team.id,
        teamName: team.name,
        leaderId: leader?.id ?? null,
        leaderName: leader?.full_name ?? null,
        totalOrders: 0,
        paidOrders: 0,
        pendingOrders: 0,
        items: [],
        invalidOrderCodes: [],
      };
      return [team.id, { summary, lines: new Map<string, PreviewLine>() }];
    }),
  );

  const orders = await tx.orders.findMany({
    where: {
      ...teamWarehouseCandidate([...teamsById.keys()]),
      ...(createdAt ? { created_at: createdAt } : {}),
    },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    select: {
      code: true,
      team_id: true,
      payment_status: true,
      order_status: true,
      seller_user_id: true,
      seller_name_snapshot: true,
      shipment: { select: { status: true, assigned_user_id: true } },
      items: {
        select: {
          variant_id: true,
          combo_id: true,
          title_snapshot: true,
          quantity: true,
          component_snapshot: true,
        },
      },
    },
  });

  const variantIds = collectVariantIds(orders.flatMap((order) => order.items));
  const owners = [...summaries.values()].flatMap(({ summary }) =>
    summary.leaderId
      ? [{ team_id: summary.teamId, leader_id: summary.leaderId }]
      : [],
  );
  const variants = variantIds.length
    ? await tx.product_variants.findMany({
        where: { id: { in: variantIds } },
        select: {
          id: true,
          sku: true,
          option1: true,
          option2: true,
          product: { select: { name: true } },
        },
      })
    : [];
  const surplus =
    variantIds.length && owners.length
      ? await tx.warehouse_team_stock.findMany({
          where: {
            OR: owners,
            good_qty: { gt: 0 },
            variant_id: { in: variantIds },
          },
          select: {
            team_id: true,
            leader_id: true,
            variant_id: true,
            good_qty: true,
          },
        })
      : [];

  const catalog = new Map(
    variants.map((variant) => [
      variant.id,
      { name: warehouseVariantName(variant), sku: variant.sku },
    ]),
  );
  const available = new Map(
    surplus.map((row) => [
      `${row.team_id}:${row.leader_id}:${row.variant_id}`,
      row.good_qty,
    ]),
  );
  const accounted = await accountedBatchOrderCodes(tx, orders);

  for (const order of orders) {
    const team = summaries.get(order.team_id ?? '');
    if (!team) continue;
    const { summary, lines } = team;
    summary.totalOrders += 1;
    if (order.payment_status === payment_status.SUCCESS)
      summary.paidOrders += 1;
    else summary.pendingOrders += 1;

    const pieces = resolveVariantPickLines(
      expandOrderItems(order.items, catalog),
      catalog,
    );
    if (!pieces?.length) {
      summary.invalidOrderCodes.push(order.code);
      continue;
    }
    const alreadyAccounted = accounted.has(order.code);
    for (const { variant_id, sku, name, quantity } of pieces) {
      addLine(lines, {
        variantId: variant_id,
        sku,
        name,
        quantity,
        teamSupply: 0,
        centralRequired: alreadyAccounted ? 0 : quantity,
      });
    }
  }

  const allLines = new Map<string, PreviewLine>();
  for (const { summary, lines } of summaries.values()) {
    summary.items = orderedLines(lines).map((line) => {
      const stock =
        available.get(
          `${summary.teamId}:${summary.leaderId}:${line.variantId}`,
        ) ?? 0;
      const { team_allocated_qty, central_qty } = allocationForLine(
        line.centralRequired,
        stock,
      );
      const allocated = {
        ...line,
        teamSupply: team_allocated_qty,
        centralRequired: central_qty,
      };
      addLine(allLines, allocated);
      return allocated;
    });
    preview.teams.push(summary);
    preview.totalOrders += summary.totalOrders;
    preview.paidOrders += summary.paidOrders;
    preview.pendingOrders += summary.pendingOrders;
  }
  return { ...preview, items: orderedLines(allLines) };
}

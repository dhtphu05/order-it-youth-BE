import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { warehouseVariantName } from './team-warehouse-read-stock';
import { readVolunteerHoldings } from './team-warehouse-volunteer-holdings';
import { collectVariantIds, expandOrderItems, resolveVariantPickLines } from './warehouse-pick-list';

type SupplyScope = { teamId: string; leaderId: string; cutoff: string };
type SupplyLine = {
  variantId: string;
  name: string;
  sku: string;
  demand: number;
  volunteerHeld: number;
  legacyCovered: number;
  teamAvailable: number;
  incoming: number;
  required: number;
};

const orderSelect = {
  code: true,
  seller_user_id: true,
  shipment: { select: { assigned_user_id: true } },
  items: { select: { variant_id: true, combo_id: true, title_snapshot: true, quantity: true, component_snapshot: true } },
  warehouse_batch_order: {
    select: {
      status: true,
      handed_over_at: true,
      recipient_id: true,
      batch: { select: { workflow_version: true, team_id: true } },
      lines: { select: { variant_id: true, leader_qty: true, central_qty: true } },
    },
  },
} satisfies Prisma.ordersSelect;

type SupplyOrder = Prisma.ordersGetPayload<{ select: typeof orderSelect }>;

function legacyQuantity(order: SupplyOrder, teamId: string, variantId: string, quantity: number) {
  const row = order.warehouse_batch_order;
  if (row?.batch.workflow_version === 1 && row.handed_over_at &&
      (!row.batch.team_id || row.batch.team_id === teamId) &&
      row.recipient_id && row.status === 'HANDED_OVER') return quantity;
  if (row?.batch.workflow_version !== 2 || row.batch.team_id !== teamId) return 0;
  const line = row.lines.find((entry) => entry.variant_id === variantId);
  return line ? Math.min(quantity, line.leader_qty + line.central_qty) : 0;
}

function summedByVariant<T extends { variant_id: string }>(
  entries: T[],
  quantity: (entry: T) => number,
) {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    totals.set(entry.variant_id, (totals.get(entry.variant_id) ?? 0) + quantity(entry));
  }
  return totals;
}

export async function readSupplyPreview(
  db: Prisma.TransactionClient,
  { teamId, leaderId, cutoff }: SupplyScope,
) {
  const through = new Date(cutoff);
  const [orders, members] = await Promise.all([
    db.orders.findMany({
      where: {
        team_id: teamId,
        created_at: { lte: through },
        deleted_at: null,
        stock_restored_at: null,
        order_status: { notIn: ['CANCELLED', 'FULFILLED'] },
        payment_status: { in: ['PENDING', 'SUCCESS'] },
        AND: [
          { OR: [
            { seller_user_id: { not: null } },
            { seller_name_snapshot: { not: null } },
            { warehouse_batch_order: { batch: { workflow_version: 2 } } },
          ] },
          { OR: [{ shipment: null }, { shipment: { status: { not: 'DELIVERED' } } }] },
          { NOT: { warehouse_batch_order: { OR: [
            { customer_handed_over_at: { not: null } },
            { bombed_at: { not: null } },
          ] } } },
        ],
      },
      select: orderSelect,
      orderBy: { code: 'asc' },
    }),
    db.team_members.findMany({
      where: { team_id: teamId, role: { in: ['STAFF', 'MANAGER'] }, user: { role: 'STAFF' } },
      select: { user_id: true, role: true },
    }),
  ]);
  // Stock held by any active lead may cover this team's demand.
  const activeLeaders = members.filter(member => member.role === 'MANAGER').map(member => member.user_id);
  const [teamStock, supply, variants] = await Promise.all([
    db.warehouse_team_stock.findMany({
      where: { team_id: teamId, leader_id: { in: activeLeaders }, good_qty: { gt: 0 } },
      select: { variant_id: true, good_qty: true },
    }),
    db.warehouse_supply_lines.findMany({
      where: { plan: { team_id: teamId, leader_id: { in: activeLeaders } } },
      select: {
        variant_id: true, ordered_qty: true, received_qty: true, accepted_qty: true,
        plan: { select: { closed: true } },
      },
    }),
    db.product_variants.findMany({
      where: { id: { in: collectVariantIds(orders.flatMap(({ items }) => items)) } },
      select: { id: true, sku: true, option1: true, option2: true, product: { select: { name: true } } },
    }),
  ]);
  const catalog = new Map(variants.map((variant) => [
    variant.id, { sku: variant.sku, name: warehouseVariantName(variant) },
  ]));
  const demand = new Map<string, SupplyLine>();
  const neededByHolder = new Map<string, Map<string, number>>();
  const memberIds = new Set(members.map(({ user_id }) => user_id));
  const orderCodes: string[] = [];
  const invalidOrderCodes: string[] = [];

  for (const order of orders) {
    orderCodes.push(order.code);
    const items = resolveVariantPickLines(expandOrderItems(order.items, catalog), catalog);
    if (!items?.length) {
      invalidOrderCodes.push(order.code);
      continue;
    }
    const assignee = order.shipment?.assigned_user_id ?? order.seller_user_id;
    for (const { variant_id: variantId, name, sku, quantity } of items) {
      const covered = legacyQuantity(order, teamId, variantId, quantity);
      const previous = demand.get(variantId);
      demand.set(variantId, {
        variantId, name, sku,
        demand: (previous?.demand ?? 0) + quantity,
        legacyCovered: (previous?.legacyCovered ?? 0) + covered,
        volunteerHeld: 0, teamAvailable: 0, incoming: 0, required: 0,
      });
      if (assignee && memberIds.has(assignee)) {
        const needs = neededByHolder.get(assignee) ?? new Map<string, number>();
        needs.set(variantId, (needs.get(variantId) ?? 0) + quantity - covered);
        neededByHolder.set(assignee, needs);
      }
    }
  }

  const coverage = await Promise.all([...neededByHolder].map(async ([volunteer, needs]) => ({
    needs,
    holdings: (await readVolunteerHoldings(db, teamId, volunteer)).items,
  })));
  const deficits = new Map<string, { variantId: string | null; name: string; quantity: number }>();
  for (const { needs, holdings } of coverage) {
    for (const { key, variantId, name, balance } of holdings) {
      const line = variantId && demand.get(variantId);
      if (line && balance > 0) {
        line.volunteerHeld += Math.min(balance, needs.get(line.variantId) ?? 0);
      }
      if (balance < 0) {
        deficits.set(key, { variantId, name, quantity: (deficits.get(key)?.quantity ?? 0) - balance });
      }
    }
  }

  const freeByVariant = summedByVariant(teamStock, (line) => line.good_qty);
  const incomingByVariant = summedByVariant(supply, (line) =>
    (line.plan.closed ? line.received_qty : line.ordered_qty) - line.accepted_qty,
  );
  const lines = [...demand.values()].sort((a, b) =>
    a.name.localeCompare(b.name, 'vi') || a.variantId.localeCompare(b.variantId),
  ).map((line) => {
    const remaining = line.demand - line.legacyCovered - line.volunteerHeld;
    const teamAvailable = Math.min(remaining, freeByVariant.get(line.variantId) ?? 0);
    const incoming = Math.min(remaining - teamAvailable, incomingByVariant.get(line.variantId) ?? 0);
    return { ...line, teamAvailable, incoming, required: remaining - teamAvailable - incoming };
  });
  const reconciliation = [...deficits.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, entry]) => entry);
  const data = { cutoff: through.toISOString(), orderCount: orders.length, orderCodes, invalidOrderCodes, lines, reconciliation };
  return {
    ...data,
    version: createHash('sha256').update(JSON.stringify({ teamId, leaderId, ...data })).digest('hex'),
  };
}

import { OrderStatus, Prisma, shipment_status } from '@prisma/client';
import { warehouseVariantName } from './team-warehouse-read-stock';
import { collectVariantIds, expandOrderItems } from './warehouse-pick-list';

export type VolunteerHolding = {
  key: string;
  variantId: string | null;
  name: string;
  balance: number;
  pendingOrders: { code: string; quantity: number }[];
};

const orderItem = {
  variant_id: true,
  combo_id: true,
  title_snapshot: true,
  quantity: true,
  component_snapshot: true,
} satisfies Prisma.order_itemsSelect;

function deliveredWithoutHandover(
  teamId: string,
  volunteerId: string,
): Prisma.ordersWhereInput {
  return {
    team_id: teamId,
    order_status: OrderStatus.FULFILLED,
    deleted_at: null,
    stock_restored_at: null,
    shipment: {
      is: { assigned_user_id: volunteerId, status: shipment_status.DELIVERED },
    },
    OR: [
      { seller_user_id: { not: null } },
      { seller_name_snapshot: { not: null } },
      {
        warehouse_batch_order: {
          is: { batch: { workflow_version: 2, team_id: teamId } },
        },
      },
    ],
    NOT: {
      OR: [
        {
          warehouse_batch_order: {
            is: {
              volunteer_id: volunteerId,
              volunteer_handed_over_at: { not: null },
              batch: { workflow_version: 2, team_id: teamId },
            },
          },
        },
        {
          warehouse_batch_order: {
            is: {
              recipient_id: volunteerId,
              status: 'HANDED_OVER',
              handed_over_at: { not: null },
              batch: { workflow_version: 1 },
            },
          },
        },
        {
          // A fulfilled order outside volunteer sales can be filed in a batch for reference.
          warehouse_batch_order: {
            is: {
              status: 'HANDED_OVER',
              handed_over_at: null,
              batch: { workflow_version: 2, team_id: teamId },
              lines: { some: { customer_qty: { gt: 0 } } },
            },
          },
        },
      ],
    },
  };
}

export async function readVolunteerHoldings(
  db: Prisma.TransactionClient,
  teamId: string,
  volunteerId: string,
) {
  const [held, delivered, pooled] = await Promise.all([
    db.warehouse_order_lines.findMany({
      where: {
        volunteer_qty: { gt: 0 },
        row: {
          volunteer_id: volunteerId,
          volunteer_handed_over_at: { not: null },
          batch: { workflow_version: 2, team_id: teamId },
        },
      },
      select: { variant_id: true, name: true, volunteer_qty: true },
    }),
    db.orders.findMany({
      where: deliveredWithoutHandover(teamId, volunteerId),
      orderBy: [{ fulfilled_at: 'desc' }, { id: 'asc' }],
      select: {
        code: true,
        items: { select: orderItem },
        warehouse_batch_order: {
          select: {
            batch: { select: { workflow_version: true } },
            lines: { select: { variant_id: true, name: true, quantity: true } },
          },
        },
      },
    }),
    db.warehouse_volunteer_pool.findMany({
      where: { team_id: teamId, volunteer_id: volunteerId, quantity: { not: 0 } },
      select: {
        variant_id: true,
        quantity: true,
        variant: {
          select: { sku: true, option1: true, option2: true, product: { select: { name: true } } },
        },
      },
    }),
  ]);

  const sources = delivered.map(({ code, items, warehouse_batch_order }) => ({
    code,
    items,
    lines:
      warehouse_batch_order?.batch.workflow_version === 2
        ? warehouse_batch_order.lines
        : [],
  }));
  const variantIds = collectVariantIds(
    sources.flatMap(({ items, lines }) => (lines.length ? [] : items)),
  );
  const variants = variantIds.length
    ? await db.product_variants.findMany({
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
  const catalog = new Map(
    variants.map((variant) => [
      variant.id,
      { sku: variant.sku, name: warehouseVariantName(variant) },
    ]),
  );
  const totals = new Map<string, VolunteerHolding>();

  const credits = [
    ...held,
    ...pooled.map(({ variant_id, quantity, variant }) => ({
      variant_id,
      name: warehouseVariantName(variant),
      volunteer_qty: quantity,
    })),
  ];
  for (const line of credits) {
    const key = `variant:${line.variant_id}`;
    const previous = totals.get(key);
    totals.set(key, {
      key,
      variantId: line.variant_id,
      name: previous?.name ?? line.name,
      balance: (previous?.balance ?? 0) + line.volunteer_qty,
      pendingOrders: [],
    });
  }

  for (const { code, items, lines } of sources) {
    const quantities = lines.length
      ? lines.map(({ variant_id, name, quantity }) => ({
          key: `variant:${variant_id}`,
          name,
          quantity,
        }))
      : expandOrderItems(items, catalog);
    for (const { key, name, quantity } of quantities) {
      if (quantity <= 0) continue;
      const previous = totals.get(key);
      totals.set(key, {
        key,
        variantId: key.startsWith('variant:')
          ? key.slice('variant:'.length)
          : null,
        name: previous?.name ?? name,
        balance: (previous?.balance ?? 0) - quantity,
        pendingOrders: [...(previous?.pendingOrders ?? []), { code, quantity }],
      });
    }
  }

  const items = [...totals.values()].sort(
    (a, b) => a.name.localeCompare(b.name, 'vi') || a.key.localeCompare(b.key),
  );
  return {
    items,
    heldQuantity: items.reduce(
      (sum, { balance }) => sum + Math.max(balance, 0),
      0,
    ),
    deficitQuantity: items.reduce(
      (sum, { balance }) => sum + Math.max(-balance, 0),
      0,
    ),
  };
}

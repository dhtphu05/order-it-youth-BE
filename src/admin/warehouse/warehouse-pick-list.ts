import { isUUID } from 'class-validator';

export type PickItem = {
  key: string;
  name: string;
  sku: string | null;
  quantity: number;
};

type OrderItem = {
  variant_id: string | null;
  combo_id: string | null;
  title_snapshot: string;
  quantity: number;
  component_snapshot: unknown;
};

type ItemLabel = Pick<PickItem, 'name' | 'sku'>;

function parseComponent(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.variant_id !== 'string' ||
    !isUUID(row.variant_id) ||
    typeof row.quantity !== 'number' ||
    !Number.isSafeInteger(row.quantity) ||
    row.quantity < 1
  ) {
    return null;
  }
  return {
    id: row.variant_id,
    sku: typeof row.sku === 'string' ? row.sku : null,
    quantity: row.quantity,
  };
}

function comboComponents(item: OrderItem) {
  if (!item.combo_id || !Array.isArray(item.component_snapshot)) return [];
  const components = item.component_snapshot.map(parseComponent);
  return components.every((component) => component !== null) ? components : [];
}

export function collectVariantIds(items: OrderItem[]) {
  return [
    ...new Set(
      items.flatMap((item) =>
        item.variant_id
          ? [item.variant_id]
          : comboComponents(item).map((component) => component.id),
      ),
    ),
  ];
}

export function expandOrderItems(
  items: OrderItem[],
  catalog: ReadonlyMap<string, ItemLabel>,
): PickItem[] {
  return combinePickItems(
    items.flatMap((item) => {
      const components = comboComponents(item);
      if (components.length > 0) {
        return components.map((component) => {
          const label = catalog.get(component.id);
          return {
            key: `variant:${component.id}`,
            name: label?.name ?? component.sku ?? item.title_snapshot,
            sku: label?.sku ?? component.sku,
            quantity: item.quantity * component.quantity,
          };
        });
      }
      const variant = item.variant_id ? catalog.get(item.variant_id) : null;
      return [
        {
          key: item.variant_id
            ? `variant:${item.variant_id}`
            : item.combo_id
              ? `combo:${item.combo_id}`
              : `item:${item.title_snapshot}`,
          name: variant?.name ?? item.title_snapshot,
          sku: variant?.sku ?? null,
          quantity: item.quantity,
        },
      ];
    }),
  );
}

export function combinePickItems(items: PickItem[]): PickItem[] {
  const totals = new Map<string, PickItem>();
  for (const item of items) {
    const existing = totals.get(item.key);
    totals.set(item.key, {
      ...item,
      quantity: (existing?.quantity ?? 0) + item.quantity,
    });
  }
  return [...totals.values()].sort(
    (a, b) => a.name.localeCompare(b.name, 'vi') || a.key.localeCompare(b.key),
  );
}

export function resolveVariantPickLines(
  items: PickItem[],
  catalog: ReadonlyMap<string, ItemLabel>,
) {
  const lines: {
    variant_id: string;
    name: string;
    sku: string;
    quantity: number;
  }[] = [];
  for (const { key, name, sku, quantity } of items) {
    const variantId = key.startsWith('variant:')
      ? key.slice('variant:'.length)
      : '';
    if (
      !catalog.has(variantId) ||
      !sku ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 2147483647
    ) {
      return null;
    }
    lines.push({ variant_id: variantId, name, sku, quantity });
  }
  return lines;
}

import { combo_pricing_type } from '@prisma/client';

type ComboPricing = {
  pricing_type: combo_pricing_type;
  list_price_vnd: number;
  amount_off_vnd: number;
  percent_off: number;
  components: ReadonlyArray<{
    quantity: number;
    unit_price_override_vnd?: number | null;
    variant: { price_vnd: number };
  }>;
};

export function calculateComboUnitPrice(combo: ComboPricing): number {
  const componentTotal = combo.components.reduce(
    (sum, component) =>
      sum +
      (component.unit_price_override_vnd ?? component.variant.price_vnd) *
        component.quantity,
    0,
  );
  let price: number;
  switch (combo.pricing_type) {
    case combo_pricing_type.FIXED_PRICE:
      price = combo.list_price_vnd;
      break;
    case combo_pricing_type.SUM_COMPONENTS:
      price = componentTotal;
      break;
    case combo_pricing_type.SUM_MINUS_AMOUNT:
      price = componentTotal - combo.amount_off_vnd;
      break;
    case combo_pricing_type.SUM_MINUS_PERCENT:
      price = Math.round((componentTotal * (100 - combo.percent_off)) / 100);
      break;
    default:
      price = componentTotal;
  }
  return Math.max(price, 0);
}

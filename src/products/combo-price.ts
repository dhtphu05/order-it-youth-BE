import { combo_pricing_type } from '@prisma/client';

type ComboPricing = {
  pricing_type: combo_pricing_type;
  list_price_vnd: number;
  amount_off_vnd: number;
  percent_off: number;
  components: {
    quantity: number;
    unit_price_override_vnd: number | null;
    variant: { price_vnd: number };
  }[];
};

export function getComboPrice(combo: ComboPricing): number {
  const total = combo.components.reduce(
    (sum, component) =>
      sum +
      component.quantity *
        (component.unit_price_override_vnd ?? component.variant.price_vnd),
    0,
  );
  const price = {
    FIXED_PRICE: combo.list_price_vnd,
    SUM_COMPONENTS: total,
    SUM_MINUS_AMOUNT: total - combo.amount_off_vnd,
    SUM_MINUS_PERCENT: Math.round((total * (100 - combo.percent_off)) / 100),
  }[combo.pricing_type];
  return Math.max(0, price);
}

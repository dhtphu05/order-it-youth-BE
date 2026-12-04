import { combo_pricing_type } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from './products.service';

const variant = (id: string, price: number) => ({
  id,
  sku: `SKU-${id}`,
  option1: null,
  option2: 'Đỏ',
  price_vnd: price,
  price_version: 1700000000n,
  stock: 14,
});

const components = [
  {
    quantity: 3,
    unit_price_override_vnd: null,
    variant: variant('variant-1', 10001),
  },
  {
    quantity: 2,
    unit_price_override_vnd: 5000,
    variant: variant('variant-2', 20000),
  },
  {
    quantity: 7,
    unit_price_override_vnd: 0,
    variant: variant('variant-3', 30000),
  },
];

const combo = (overrides: Record<string, unknown> = {}) => ({
  id: 'combo-1',
  name: 'Combo gây quỹ',
  slug: 'combo-gay-quy',
  cover_image_url: null,
  pricing_type: combo_pricing_type.SUM_COMPONENTS,
  list_price_vnd: 12345,
  amount_off_vnd: 5000,
  percent_off: 25,
  price_version: 1700000001n,
  is_active: true,
  components,
  ...overrides,
});

describe('ProductsService authoritative public combo prices', () => {
  let service: ProductsService;
  const prisma = { combos: { findMany: jest.fn() } };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ProductsService(prisma as unknown as PrismaService);
  });

  it.each([
    [combo_pricing_type.FIXED_PRICE, 12345],
    [combo_pricing_type.SUM_COMPONENTS, 40003],
    [combo_pricing_type.SUM_MINUS_AMOUNT, 35003],
    [combo_pricing_type.SUM_MINUS_PERCENT, 30002],
  ])(
    'returns computed_price_vnd for %s using quantities and nullable/zero/nonzero overrides',
    async (pricingType, expected) => {
      prisma.combos.findMany.mockResolvedValue([
        combo({ pricing_type: pricingType }),
      ]);

      const result = await service.listActiveCombos();

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(
        expect.objectContaining({ computed_price_vnd: expected }),
      );
    },
  );

  it('rounds a fractional percentage discount to the nearest VND, including a half VND', async () => {
    prisma.combos.findMany.mockResolvedValue([
      combo({
        pricing_type: combo_pricing_type.SUM_MINUS_PERCENT,
        percent_off: 50,
        components: [
          {
            quantity: 1,
            unit_price_override_vnd: null,
            variant: variant('variant-1', 10001),
          },
        ],
      }),
    ]);

    const [result] = await service.listActiveCombos();

    expect(result).toEqual(
      expect.objectContaining({ computed_price_vnd: 5001 }),
    );
  });

  it.each([
    {
      pricing_type: combo_pricing_type.SUM_MINUS_AMOUNT,
      amount_off_vnd: 999999,
    },
    { pricing_type: combo_pricing_type.SUM_MINUS_PERCENT, percent_off: 150 },
    { pricing_type: combo_pricing_type.FIXED_PRICE, list_price_vnd: -1 },
  ])('clamps negative results to zero ($pricing_type)', async (pricing) => {
    prisma.combos.findMany.mockResolvedValue([combo(pricing)]);

    const [result] = await service.listActiveCombos();

    expect(result).toEqual(expect.objectContaining({ computed_price_vnd: 0 }));
  });

  it('adds the computed price while preserving every existing public combo field and shape', async () => {
    prisma.combos.findMany.mockResolvedValue([combo()]);

    const result = await service.listActiveCombos();

    expect(result).toEqual([
      {
        id: 'combo-1',
        name: 'Combo gây quỹ',
        slug: 'combo-gay-quy',
        image_url: null,
        cover_image_url: null,
        stock: 2,
        pricing_type: combo_pricing_type.SUM_COMPONENTS,
        list_price_vnd: 12345,
        amount_off_vnd: 5000,
        percent_off: 25,
        price_version: 1700000001,
        computed_price_vnd: 40003,
        components: components.map((component) => ({
          quantity: component.quantity,
          unit_price_override_vnd: component.unit_price_override_vnd,
          variant: {
            ...component.variant,
            price_version: 1700000000,
          },
        })),
      },
    ]);
    expect(prisma.combos.findMany).toHaveBeenCalledWith({
      where: { is_active: true },
      include: { components: { include: { variant: true } } },
      orderBy: { name: 'asc' },
    });
  });
});

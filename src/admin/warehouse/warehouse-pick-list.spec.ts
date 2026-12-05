import { combinePickItems, expandOrderItems } from './warehouse-pick-list';

const breadVariant = '0e62f6da-f32a-4787-aa56-aaa4ce4bf8d7';
const teaVariant = 'c7138f11-46e2-4a4c-ab06-fb4fac0713c0';
const summerCombo = '3a15554c-bb24-4f40-b8cc-2fb6a0600973';
const catalog = new Map([
  [breadVariant, { name: 'Bánh mì', sku: 'BANH' }],
  [teaVariant, { name: 'Trà đào', sku: 'TRA' }],
]);

describe('warehouse pick list', () => {
  it('sums standalone quantities and historical combo quantities by variant', () => {
    const items = expandOrderItems(
      [
        {
          variant_id: breadVariant,
          combo_id: null,
          title_snapshot: 'Bánh mì',
          quantity: 3,
          component_snapshot: null,
        },
        {
          variant_id: null,
          combo_id: summerCombo,
          title_snapshot: 'Combo mùa hè',
          quantity: 2,
          component_snapshot: [
            { variant_id: breadVariant, sku: 'BANH-CU', quantity: 2 },
            { variant_id: teaVariant, sku: 'TRA', quantity: 1 },
          ],
        },
      ],
      catalog,
    );
    expect(combinePickItems(items)).toEqual([
      {
        key: `variant:${breadVariant}`,
        name: 'Bánh mì',
        sku: 'BANH',
        quantity: 7,
      },
      {
        key: `variant:${teaVariant}`,
        name: 'Trà đào',
        sku: 'TRA',
        quantity: 2,
      },
    ]);
  });

  it('keeps a historic combo as an item if its component information is incomplete', () => {
    expect(
      expandOrderItems(
        [
          {
            variant_id: null,
            combo_id: summerCombo,
            title_snapshot: 'Combo cũ',
            quantity: 2,
            component_snapshot: [
              { variant_id: breadVariant, sku: 'BANH', quantity: 1 },
              { variant_id: teaVariant, sku: 'TRA' },
            ],
          },
        ],
        catalog,
      ),
    ).toEqual([
      { key: `combo:${summerCombo}`, name: 'Combo cũ', sku: null, quantity: 2 },
    ]);
  });
});

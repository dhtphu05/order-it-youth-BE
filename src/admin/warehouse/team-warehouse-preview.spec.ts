import { BadRequestException } from '@nestjs/common';
import { Prisma, payment_status } from '@prisma/client';
import { readWarehousePreview } from './team-warehouse-preview';
import { teamWarehouseCandidate } from './team-warehouse-command-create';

const tea = '70186822-3c1f-44be-a540-2a4ef145a3d5';
const cake = 'a7350b7b-755f-4d49-ab11-878dfe9be461';

const teams = [
  {
    id: 'team-a',
    name: 'Đội A',
    members: [{ user: { id: 'leader-a', full_name: 'An' } }],
  },
  {
    id: 'team-b',
    name: 'Đội B',
    members: [
      { user: { id: 'leader-a', full_name: 'An' } },
      { user: { id: 'leader-b', full_name: 'Bình' } },
    ],
  },
  { id: 'team-c', name: 'Đội C', members: [] },
];

const line = (variant: string, quantity: number) => ({
  variant_id: variant,
  combo_id: null,
  title_snapshot: 'Món',
  quantity,
  component_snapshot: null,
});
const combo = {
  variant_id: null,
  combo_id: 'combo',
  title_snapshot: 'Combo',
  quantity: 2,
  component_snapshot: [
    { variant_id: tea, quantity: 2 },
    { variant_id: cake, quantity: 1 },
  ],
};

function order(
  team_id: string,
  code: string,
  items: (ReturnType<typeof line> | typeof combo)[],
  status: payment_status = payment_status.PENDING,
) {
  return { team_id, code, payment_status: status, items };
}

function fixture() {
  const db = {
    teams: { findMany: jest.fn().mockResolvedValue(teams) },
    orders: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          order('team-a', 'A-1', [combo, line(tea, 2)], payment_status.SUCCESS),
          order('team-b', 'B-1', [line(tea, 4)]),
          order('team-c', 'C-1', [line(cake, 2)]),
          order('team-a', 'BAD-1', [
            line(tea, 20),
            { ...combo, component_snapshot: [] },
          ]),
          order('team-a', 'BAD-2', []),
          order('team-a', 'BAD-3', [line('not-present-in-catalog', 1)]),
        ]),
    },
    product_variants: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: tea,
          sku: 'TRA',
          product: { name: 'Trà' },
          option1: 'Lớn',
          option2: null,
        },
        {
          id: cake,
          sku: 'BANH',
          product: { name: 'Bánh' },
          option1: null,
          option2: null,
        },
      ]),
    },
    warehouse_team_stock: {
      findMany: jest
        .fn<Promise<unknown[]>, [Prisma.warehouse_team_stockFindManyArgs]>()
        .mockResolvedValue([
          {
            team_id: 'team-a',
            leader_id: 'leader-a',
            variant_id: tea,
            good_qty: 10,
          },
          {
            team_id: 'team-b',
            leader_id: 'leader-a',
            variant_id: tea,
            good_qty: 25,
          },
          {
            team_id: 'team-b',
            leader_id: 'leader-b',
            variant_id: tea,
            good_qty: 1,
          },
        ]),
    },
  };
  return { db, tx: db as unknown as Prisma.TransactionClient };
}

describe('warehouse preview', () => {
  it('groups candidates across teams, expands combos and caps each team’s usable stock', async () => {
    const { db, tx } = fixture();
    const result = await readWarehousePreview(tx, {});
    expect(db.orders.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ...teamWarehouseCandidate(['team-a', 'team-b', 'team-c']),
          deleted_at: null,
        },
      }),
    );
    expect(db.warehouse_team_stock.findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        OR: [{ team_id: 'team-a', leader_id: 'leader-a' }],
        good_qty: { gt: 0 },
      },
    });
    expect(result).toMatchObject({
      totalOrders: 6,
      paidOrders: 1,
      pendingOrders: 5,
      items: [
        {
          variantId: cake,
          sku: 'BANH',
          quantity: 4,
          teamSupply: 0,
          centralRequired: 4,
        },
        {
          variantId: tea,
          sku: 'TRA',
          quantity: 10,
          teamSupply: 6,
          centralRequired: 4,
        },
      ],
      teams: [
        {
          teamId: 'team-a',
          leaderId: 'leader-a',
          totalOrders: 4,
          paidOrders: 1,
          pendingOrders: 3,
          invalidOrderCodes: ['BAD-1', 'BAD-2', 'BAD-3'],
        },
        { teamId: 'team-b', leaderId: null, totalOrders: 1 },
        { teamId: 'team-c', leaderId: null, totalOrders: 1 },
      ],
    });
  });

  it('uses only the exact selected manager even when one manager belongs to another team', async () => {
    const { db, tx } = fixture();
    db.teams.findMany.mockResolvedValue([teams[1]]);
    db.orders.findMany.mockResolvedValue([
      order('team-b', 'B-1', [line(tea, 4)]),
    ]);
    const result = await readWarehousePreview(tx, {
      teamId: 'team-b',
      leaders: [{ teamId: 'team-b', leaderId: 'leader-b' }],
    });
    expect(db.teams.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { is_active: true, id: 'team-b' },
      }),
    );
    expect(result).toMatchObject({
      totalOrders: 1,
      items: [
        { variantId: tea, quantity: 4, teamSupply: 1, centralRequired: 3 },
      ],
      teams: [{ teamId: 'team-b', leaderId: 'leader-b', leaderName: 'Bình' }],
    });
  });

  it('rejects duplicate, unknown, or out-of-scope manager selections before reading stock', async () => {
    const { db, tx } = fixture();
    await expect(
      readWarehousePreview(tx, {
        leaders: [
          { teamId: 'team-b', leaderId: 'leader-b' },
          { teamId: 'team-b', leaderId: 'leader-a' },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      readWarehousePreview(tx, {
        leaders: [{ teamId: 'team-b', leaderId: 'unknown' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    db.teams.findMany.mockResolvedValue([teams[1]]);
    await expect(
      readWarehousePreview(tx, {
        teamId: 'team-b',
        leaders: [{ teamId: 'team-a', leaderId: 'leader-a' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    db.teams.findMany.mockResolvedValue([]);
    await expect(
      readWarehousePreview(tx, { teamId: 'disabled' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.orders.findMany).not.toHaveBeenCalled();
    expect(db.warehouse_team_stock.findMany).not.toHaveBeenCalled();
  });

  it('combines the eligible team scope with inclusive creation timestamps', async () => {
    const { db, tx } = fixture();
    const range = {
      from: '2026-12-07T08:30:00.000+07:00',
      to: '2026-12-07T11:30:59.999+07:00',
    };
    await readWarehousePreview(tx, range);
    expect(db.orders.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ...teamWarehouseCandidate(['team-a', 'team-b', 'team-c']),
          created_at: {
            gte: new Date('2026-12-07T01:30:00.000Z'),
            lt: new Date('2026-12-07T04:31:00.000Z'),
          },
        },
      }),
    );
  });

  it('rejects reversed timestamps before reading the preview', async () => {
    const { db, tx } = fixture();
    const range = {
      from: '2026-12-07T04:30:00.000Z',
      to: '2026-12-07T01:30:59.999Z',
    };
    await expect(readWarehousePreview(tx, range)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(db.orders.findMany).not.toHaveBeenCalled();
  });

  it('returns zero counts for an empty scope and avoids querying inventory', async () => {
    const { db, tx } = fixture();
    db.teams.findMany.mockResolvedValue([]);
    db.orders.findMany.mockResolvedValue([]);
    const { computedAt, ...preview } = await readWarehousePreview(tx, {});
    expect(new Date(computedAt).toISOString()).toBe(computedAt);
    expect(preview).toEqual({
      teams: [],
      items: [],
      totalOrders: 0,
      paidOrders: 0,
      pendingOrders: 0,
    });
    expect(db.product_variants.findMany).not.toHaveBeenCalled();
    expect(db.warehouse_team_stock.findMany).not.toHaveBeenCalled();
  });
});

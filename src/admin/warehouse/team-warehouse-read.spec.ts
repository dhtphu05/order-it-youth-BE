import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  OrderStatus,
  warehouse_handover_status as Status,
} from '@prisma/client';
import {
  RecoverWarehouseOrderDto,
  TeamWarehouseOrdersQueryDto,
} from './team-warehouse-dto';
import {
  aggregateWarehousePickList,
  linkedOrder,
  readWarehouseOrder,
  readUnbatchedOrder,
  warehouseOrderPhase,
  warehouseVolunteerIdentity,
} from './team-warehouse-read-model';

const variantId = '70186822-3c1f-44be-a540-2a4ef145a3d5';
const requestId = '70b33b85-c7b8-4f18-b418-5bb4a726c183';
const teamId = 'd4077bb4-f589-4018-8e15-fef185097921';
const baseState = {
  status: Status.WAITING,
  volunteer_handed_over_at: null,
  customer_handed_over_at: null,
  bombed_at: null,
  order: { order_status: OrderStatus.CREATED },
};
const line = {
  variantId,
  sku: 'SKU1',
  name: 'Túi',
  quantity: 5,
  teamSupply: 2,
  centralRemaining: 3,
};

describe('team warehouse read model', () => {
  it('exposes the stored payment method for batched and unbatched cash orders', () => {
    const order = {
      id: 'order',
      code: 'ABC234',
      full_name: 'Khách hàng',
      order_status: 'FULFILLED',
      payment_status: 'SUCCESS',
      payment_method: 'CASH',
      grand_total_vnd: 45000,
      updated_at: new Date(),
      fulfilled_at: new Date(),
      payments: [],
    };
    expect(linkedOrder).toMatchObject({ payment_method: true });
    expect(
      readWarehouseOrder({
        ...baseState,
        id: 'row',
        order_id: order.id,
        batch_id: 'batch',
        code: order.code,
        order,
        lines: [],
      } as any),
    ).toMatchObject({
      paymentMethod: 'CASH',
      paymentStatus: 'SUCCESS',
      phase: 'DELIVERED',
    });
    expect(readUnbatchedOrder(order as any, null, [], 'seller')).toMatchObject({
      paymentMethod: 'CASH',
      paymentStatus: 'SUCCESS',
      phase: 'DELIVERED',
    });
    expect(
      readWarehouseOrder({
        ...baseState,
        id: 'old-row',
        order_id: null,
        batch_id: 'batch',
        order: null,
        lines: [],
      } as any),
    ).toMatchObject({ paymentMethod: null });
  });

  it('classifies handover phases separately from payment', () => {
    expect(warehouseOrderPhase(baseState)).toBe('AT_CENTRAL');
    expect(
      warehouseOrderPhase({ ...baseState, status: Status.NEEDS_STOCK }),
    ).toBe('NEEDS_STOCK');
    expect(
      warehouseOrderPhase({ ...baseState, status: Status.HANDED_OVER }),
    ).toBe('AT_LEADER');
    expect(
      warehouseOrderPhase({
        ...baseState,
        volunteer_handed_over_at: new Date(),
      }),
    ).toBe('AT_VOLUNTEER');
    expect(
      warehouseOrderPhase({
        ...baseState,
        customer_handed_over_at: new Date(),
      }),
    ).toBe('DELIVERED');
    expect(
      warehouseOrderPhase({
        ...baseState,
        volunteer_handed_over_at: new Date(),
        bombed_at: new Date(),
      }),
    ).toBe('CANCELLED');
  });

  it('uses the assigned member’s profile when an older shipment has only a user id', () => {
    const order = {
      seller_user_id: null,
      seller_name_snapshot: null,
      seller: null,
      shipment: {
        assigned_user_id: 'assigned',
        assigned_name: ' ',
        assigned_user: { full_name: 'Trần Bình', role: 'STAFF' as const },
      },
    };
    expect(warehouseVolunteerIdentity(order)).toEqual({
      id: 'assigned',
      name: 'Trần Bình',
    });
    expect(
      warehouseVolunteerIdentity(
        {
          ...order,
          shipment: {
            ...order.shipment,
            assigned_user: { full_name: 'Quản trị viên', role: 'ADMIN' },
          },
        },
        { recipient_id: 'assigned', recipient_name: 'Quản trị viên' },
      ),
    ).toEqual({ id: null, name: null });
    expect(
      warehouseVolunteerIdentity({
        ...order,
        seller_user_id: 'seller',
        seller_name_snapshot: '',
        seller: { full_name: 'Nguyễn An' },
      }),
    ).toEqual({ id: 'seller', name: 'Nguyễn An' });
    expect(
      warehouseVolunteerIdentity({
        ...order,
        seller_user_id: 'seller',
      }),
    ).toEqual({ id: 'seller', name: null });
    expect(
      warehouseVolunteerIdentity(null, {
        recipient_id: 'previous',
        recipient_name: 'TNV cũ',
      }),
    ).toEqual({ id: 'previous', name: 'TNV cũ' });
  });

  it('subtracts reused quantities by SKU and ignores canceled rows', () => {
    expect(
      aggregateWarehousePickList([
        { phase: 'AT_CENTRAL', items: [line] },
        {
          phase: 'AT_LEADER',
          items: [{ ...line, quantity: 7, centralRemaining: 0 }],
        },
        { phase: 'CANCELLED', items: [line] },
      ]),
    ).toEqual([
      {
        variantId,
        sku: 'SKU1',
        name: 'Túi',
        quantity: 12,
        teamSupply: 4,
        centralRequired: 8,
        centralRemaining: 3,
      },
    ]);
  });
});

describe('team warehouse request validation', () => {
  it('validates nested item boundaries and rejects duplicate SKUs', async () => {
    const item = { variantId, good: 1, damaged: 0 };
    expect(
      await validate(
        plainToInstance(RecoverWarehouseOrderDto, { requestId, items: [item] }),
      ),
    ).toEqual([]);
    expect(
      await validate(
        plainToInstance(RecoverWarehouseOrderDto, {
          requestId,
          items: [item, item],
        }),
      ),
    ).not.toEqual([]);
    expect(
      await validate(
        plainToInstance(RecoverWarehouseOrderDto, {
          requestId,
          items: [{ ...item, damaged: -1 }],
        }),
      ),
    ).not.toEqual([]);
  });

  it('parses false as false and rejects malformed team scopes', async () => {
    const query = plainToInstance(TeamWarehouseOrdersQueryDto, {
      teamId,
      pendingRecovery: 'false',
    });
    expect(query.pendingRecovery).toBe(false);
    expect(await validate(query)).toEqual([]);
    expect(
      await validate(
        plainToInstance(TeamWarehouseOrdersQueryDto, {
          teamId: 'other-team',
          pendingRecovery: 'unknown',
        }),
      ),
    ).not.toEqual([]);
  });
});

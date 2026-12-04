import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from './orders.service';

describe('OrdersService checkout response', () => {
  it('returns the persisted product title for idempotent checkout receipts', async () => {
    const prisma = {
      idempotency_keys: {
        findFirst: jest.fn().mockResolvedValue({ order_code: 'IT-001' }),
      },
      orders: {
        findFirst: jest.fn().mockResolvedValue({
          code: 'IT-001',
          created_by_user_id: 'staff-id',
          full_name: 'Khách vãng lai',
          phone: '0000000000',
          fulfillment_type: 'PICKUP_SCHOOL',
          payment_method: 'CASH',
          payment_status: 'PENDING',
          order_status: 'CREATED',
          grand_total_vnd: 50000,
          delivery_attempts: 0,
          items: [
            {
              title_snapshot: 'Áo thiện nguyện – Nhỏ',
              variant_id: 'variant-1',
              combo_id: null,
              unit_price_vnd: 25000,
              quantity: 2,
              line_total_vnd: 50000,
            },
          ],
        }),
      },
    };
    const service = new OrdersService(
      prisma as unknown as PrismaService,
      {} as ConfigService,
    );
    const response = await service.checkout(
      {
        idem_scope: 'quick_order',
        idem_key: 'retry-key',
        items: [{ variant_id: 'variant-1', quantity: 2, price_version: 1 }],
      },
      undefined,
      { userId: 'staff-id' },
    );
    expect(response.items).toEqual([
      {
        title: 'Áo thiện nguyện – Nhỏ',
        variant_id: 'variant-1',
        combo_id: null,
        unit_price_vnd: 25000,
        quantity: 2,
        line_total_vnd: 50000,
      },
    ]);
    expect(JSON.parse(JSON.stringify(response)).items[0].title).toBe(
      'Áo thiện nguyện – Nhỏ',
    );
  });
});

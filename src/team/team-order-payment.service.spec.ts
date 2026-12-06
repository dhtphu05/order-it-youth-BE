import { OrderStatus, payment_method, payment_status } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TeamOrderPaymentService } from './team-order-payment.service';

describe('team order payment confirmation', () => {
  const input = {
    method: payment_method.MANUAL_TRANSFER,
    transactionId: 'BANK-123',
  };
  let db: any;
  let service: TeamOrderPaymentService;
  let order: any;

  beforeEach(() => {
    order = {
      id: 'order',
      team_id: 'team',
      code: 'QRA123',
      seller_user_id: 'tnv',
      payment_status: payment_status.PENDING,
      payment_method: payment_method.VIETQR,
      order_status: OrderStatus.FULFILLED,
      grand_total_vnd: 41000,
      stock_restored_at: null,
    };
    db = {
      orders: {
        findUnique: jest.fn().mockImplementation(() => Promise.resolve(order)),
        update: jest.fn(),
      },
      warehouse_batch_orders: { findUnique: jest.fn() },
      payments: { create: jest.fn() },
      audit_logs: { create: jest.fn() },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ full_name: 'Tình nguyện viên A' }]),
      $transaction: jest.fn().mockImplementation((operation) => operation(db)),
    };
    service = new TeamOrderPaymentService(db as PrismaService);
  });

  it('records the server total, distinguishes TNV confirmation and preserves fulfilment', async () => {
    await expect(service.confirm('tnv', 'QRA123', input)).resolves.toEqual({
      ok: true,
    });
    expect(db.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        order_id: 'order',
        amount_vnd: 41000,
        transaction_id: 'BANK-123',
        provider_payload: expect.objectContaining({
          source: 'VOLUNTEER_CONFIRMATION',
          confirmed_by_user_id: 'tnv',
          confirmed_by: 'Tình nguyện viên A',
        }),
      }),
    });
    expect(db.orders.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: expect.objectContaining({
        order_status: OrderStatus.FULFILLED,
        payment_status: payment_status.SUCCESS,
      }),
    });
  });

  it('preserves the cash order marker when its seller confirms a bank transfer', async () => {
    order.payment_method = payment_method.CASH;
    await expect(service.confirm('tnv', 'QRA123', input)).resolves.toEqual({
      ok: true,
    });
    expect(db.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        method: payment_method.MANUAL_TRANSFER,
        amount_vnd: 41000,
      }),
    });
    expect(db.orders.update).toHaveBeenCalledWith({
      where: { id: 'order' },
      data: expect.objectContaining({
        payment_status: payment_status.SUCCESS,
        order_status: OrderStatus.FULFILLED,
      }),
    });
    expect(db.orders.update.mock.calls[0][0].data).not.toHaveProperty('payment_method');
    expect(db.payments.create).toHaveBeenCalledTimes(1);
  });

  it('keeps the transfer order preference when its seller confirms a cash receipt', async () => {
    await expect(service.confirm('tnv', 'QRA123', { method: payment_method.CASH })).resolves.toEqual({ ok: true });
    expect(db.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ method: payment_method.CASH, amount_vnd: 41000 }),
    });
    const [{ data }] = db.orders.update.mock.calls[0];
    expect(data.payment_method ?? order.payment_method).toEqual(payment_method.VIETQR);
    expect(data).toMatchObject({
      payment_status: payment_status.SUCCESS,
      order_status: OrderStatus.FULFILLED,
    });
  });

  it('does not allow another member of the same team to confirm the seller’s order', async () => {
    await expect(service.confirm('other', 'QRA123', input)).rejects.toThrow();
    expect(db.payments.create).not.toHaveBeenCalled();
  });

  it('requires actual handover for a v2 order without a recorded seller', async () => {
    order.seller_user_id = null;
    const row = {
      volunteer_id: null,
      recipient_id: 'tnv',
      handed_over_at: new Date(),
      batch: { workflow_version: 2 },
    };
    db.warehouse_batch_orders.findUnique.mockResolvedValue(row);
    await expect(service.confirm('tnv', 'QRA123', input)).rejects.toThrow();
    expect(db.payments.create).not.toHaveBeenCalled();
    db.warehouse_batch_orders.findUnique.mockResolvedValue({
      ...row,
      volunteer_id: 'tnv',
    });
    await expect(service.confirm('tnv', 'QRA123', input)).resolves.toEqual({
      ok: true,
    });
  });

  it('does not create a second payment on retry after success', async () => {
    order.payment_status = payment_status.SUCCESS;
    await expect(service.confirm('tnv', 'QRA123', input)).resolves.toEqual({
      ok: true,
    });
    expect(db.payments.create).not.toHaveBeenCalled();
  });

  it('rejects a cancelled order and an inactive membership', async () => {
    order.order_status = OrderStatus.CANCELLED;
    await expect(service.confirm('tnv', 'QRA123', input)).rejects.toThrow();
    order.order_status = OrderStatus.CREATED;
    db.$queryRaw.mockResolvedValue([]);
    await expect(service.confirm('tnv', 'QRA123', input)).rejects.toThrow();
    expect(db.payments.create).not.toHaveBeenCalled();
  });
});

import { Test, TestingModule } from '@nestjs/testing';
import { AdminOrdersService } from './admin-orders.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OrdersService } from '../../orders/orders.service';

describe('AdminOrdersService', () => {
  let service: AdminOrdersService;

  const mockPrismaService = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    audit_logs: { create: jest.fn() },
    bank_transactions: { findFirst: jest.fn().mockResolvedValue(null) },
    idempotency_keys: { findFirst: jest.fn().mockResolvedValue(null) },
    order_items: { findMany: jest.fn() },
    product_variants: { count: jest.fn(), update: jest.fn() },
    stock_movements: { create: jest.fn() },
    orders: {
      count: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _count: 0, _sum: { grand_total_vnd: null } }),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
  };

  const mockOrdersService = {};

  beforeEach(async () => {
    mockPrismaService.$transaction.mockImplementation(
      (work: ((client: typeof mockPrismaService) => unknown) | Promise<unknown>[]) =>
        typeof work === 'function' ? work(mockPrismaService) : Promise.all(work),
    );
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminOrdersService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: OrdersService, useValue: mockOrdersService },
      ],
    }).compile();

    service = module.get<AdminOrdersService>(AdminOrdersService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('includes team and assignment information in order lists', async () => {
    const order = {
      code: 'IT001',
      team: { id: 'team-id', code: 'A', name: 'Đội A' },
      shipment: { assigned_name: 'Nguyễn Lan' },
    };
    mockPrismaService.orders.aggregate.mockResolvedValue({ _count: 1, _sum: { grand_total_vnd: 0 } });
    mockPrismaService.orders.findMany.mockResolvedValue([order]);

    await expect(service.list({ page: 1, limit: 20 })).resolves.toMatchObject({ data: [order] });
    expect(mockPrismaService.orders.findMany).toHaveBeenCalledWith({
      where: { deleted_at: null },
      include: expect.objectContaining({
        items: true,
        payments: true,
        shipment: true,
        team: { select: { id: true, code: true, name: true } },
      }),
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 20,
    });
  });

  it('lists archived orders only on request', async () => {
    await service.list({ page: 1, limit: 20, visibility: 'deleted' });
    expect(mockPrismaService.orders.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { deleted_at: { not: null } },
        orderBy: [{ deleted_at: 'desc' }, { id: 'desc' }],
      }),
    );
  });

  describe('deleteOrder', () => {
    const order = {
      id: 'order-id',
      code: 'IT-CHECKOUT',
      order_status: 'CREATED',
      payment_status: 'PENDING',
      payments: [],
    };
    beforeEach(() => {
      jest.clearAllMocks();
      mockPrismaService.$queryRaw.mockResolvedValue([{ id: 'admin' }]);
      mockPrismaService.orders.findUnique.mockResolvedValue(order);
      mockPrismaService.orders.findUniqueOrThrow.mockResolvedValue(order);
    });

    it('archives and audits a historical order without claiming a stock restoration', async () => {
      const result = await service.deleteOrder(order.id, 'admin');
      expect(result.id).toBe(order.id);
      expect(result.deleted_at).toBeInstanceOf(Date);
      expect(mockPrismaService.orders.update).toHaveBeenCalledWith({
        where: { id: order.id },
        data: {
          deleted_at: result.deleted_at,
          order_status: 'CANCELLED',
          cancelled_at: result.deleted_at,
          cancelled_reason: 'Xóa đơn thừa',
          stock_restored_at: undefined,
        },
      });
      expect(mockPrismaService.audit_logs.create).toHaveBeenCalledWith({
        data: {
          actor_user_id: 'admin',
          action: 'DELETE_ORDER',
          entity: 'ORDER',
          entity_id: order.id,
          created_at: result.deleted_at,
          details: {
            code: order.code,
            previous_status: 'CREATED',
            stock_status: 'NO_CHECKOUT_RECORD',
            restored_variants: {},
          },
        },
      });
    });

    it('restores variants from the original items and combo snapshot', async () => {
      const variant = '3cf5818b-e1ba-4949-88ad-4bd64934d858';
      const component = '1b48b36a-ee96-4213-a840-42243c2f2691';
      mockPrismaService.idempotency_keys.findFirst.mockResolvedValueOnce({
        id: 'checkout',
      });
      mockPrismaService.order_items.findMany.mockResolvedValueOnce([
        {
          variant_id: variant,
          combo_id: null,
          quantity: 2,
          title_snapshot: 'Món A',
        },
        {
          variant_id: null,
          combo_id: 'combo',
          quantity: 3,
          title_snapshot: 'Combo',
          component_snapshot: [
            { variant_id: variant, quantity: 1 },
            { variant_id: component, quantity: 2 },
          ],
        },
      ]);
      mockPrismaService.product_variants.count.mockResolvedValueOnce(2);

      const result = await service.deleteOrder(order.id, 'admin');

      expect(mockPrismaService.product_variants.update).toHaveBeenCalledTimes(
        2,
      );
      expect(mockPrismaService.product_variants.update).toHaveBeenCalledWith({
        where: { id: variant },
        data: { stock: { increment: 5 } },
      });
      expect(mockPrismaService.product_variants.update).toHaveBeenCalledWith({
        where: { id: component },
        data: { stock: { increment: 6 } },
      });
      expect(mockPrismaService.orders.update).toHaveBeenCalledWith({
        where: { id: order.id },
        data: {
          deleted_at: result.deleted_at,
          order_status: 'CANCELLED',
          cancelled_at: result.deleted_at,
          cancelled_reason: 'Xóa đơn thừa',
          stock_restored_at: result.deleted_at,
        },
      });
    });

    it('returns an already archived order without rewriting it', async () => {
      const deleted_at = new Date('2026-12-05T10:00:00Z');
      mockPrismaService.orders.findUnique.mockResolvedValueOnce({
        ...order,
        deleted_at,
      });
      await expect(service.deleteOrder(order.id, 'admin')).resolves.toEqual({
        id: order.id,
        deleted_at,
      });
      expect(mockPrismaService.orders.update).not.toHaveBeenCalled();
      expect(mockPrismaService.audit_logs.create).not.toHaveBeenCalled();
    });

    it('rejects an actor without a persisted admin role before locking the order', async () => {
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);
      await expect(
        service.deleteOrder(order.id, 'staff'),
      ).rejects.toMatchObject({ status: 403 });
      expect(mockPrismaService.orders.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      { warehouse_batch_order: { id: 'row' } },
      { payments: [{ status: 'SUCCESS' }] },
      { shipment: { status: 'IN_TRANSIT' } },
      { delivery_failed_at: new Date() },
    ])('keeps an order that already progressed: %j', async (context) => {
      mockPrismaService.orders.findUniqueOrThrow.mockResolvedValueOnce({
        ...order,
        ...context,
      });
      await expect(
        service.deleteOrder(order.id, 'admin'),
      ).rejects.toMatchObject({ status: 409 });
      expect(mockPrismaService.orders.update).not.toHaveBeenCalled();
    });

    it('returns 404 when the order does not exist', async () => {
      mockPrismaService.orders.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.deleteOrder(order.id, 'admin'),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
});

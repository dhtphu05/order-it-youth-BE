import { Test, TestingModule } from '@nestjs/testing';
import { AdminOrdersService } from './admin-orders.service';
import { PrismaService } from '../../prisma/prisma.service';
import { OrdersService } from '../../orders/orders.service';
import { NotFoundException } from '@nestjs/common';

describe('AdminOrdersService', () => {
  let service: AdminOrdersService;
  let prisma: PrismaService;

  const mockPrismaService = {
    $transaction: jest.fn(async (work) => work(mockPrismaService)),
    $queryRaw: jest.fn(),
    warehouse_batch_orders: { findUnique: jest.fn().mockResolvedValue(null) },
    orders: {
      count: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      delete: jest.fn(),
    },
  };

  const mockOrdersService = {};

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminOrdersService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: OrdersService, useValue: mockOrdersService },
      ],
    }).compile();

    service = module.get<AdminOrdersService>(AdminOrdersService);
    prisma = module.get<PrismaService>(PrismaService);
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
    mockPrismaService.orders.count.mockResolvedValue(1);
    mockPrismaService.orders.findMany.mockResolvedValue([order]);

    await expect(service.list({})).resolves.toMatchObject({ data: [order] });
    expect(mockPrismaService.orders.findMany).toHaveBeenCalledWith({
      where: {},
      include: {
        items: true,
        payments: true,
        shipment: true,
        team: { select: { id: true, code: true, name: true } },
      },
      orderBy: { created_at: 'desc' },
      skip: 0,
      take: 20,
    });
  });

  describe('deleteOrder', () => {
    it('should delete an order if it exists', async () => {
      const orderId = 'order-uuid';
      mockPrismaService.orders.findUnique.mockResolvedValue({ id: orderId });
      mockPrismaService.orders.delete.mockResolvedValue({ id: orderId });

      const result = await service.deleteOrder(orderId);

      expect(result).toEqual({
        message: 'Order deleted successfully',
        id: orderId,
      });
      expect(prisma.orders.delete).toHaveBeenCalledWith({
        where: { id: orderId },
      });
    });

    it('keeps orders that have a warehouse record for reconciliation', async () => {
      mockPrismaService.orders.findUnique.mockResolvedValue({ id: 'warehouse-order' });
      mockPrismaService.warehouse_batch_orders.findUnique.mockResolvedValueOnce({ id: 'row' });
      await expect(service.deleteOrder('warehouse-order')).rejects.toMatchObject({ status: 409 });
    });

    it('should throw NotFoundException if order does not exist', async () => {
      const orderId = 'non-existent-uuid';
      mockPrismaService.orders.findUnique.mockResolvedValue(null);

      await expect(service.deleteOrder(orderId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});

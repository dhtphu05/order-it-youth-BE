import { Test, TestingModule } from '@nestjs/testing';
import { TeamShipmentsService } from './team-shipments.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConflictException, ForbiddenException } from '@nestjs/common';

describe('TeamShipmentsService', () => {
  let service: TeamShipmentsService;
  let prisma: PrismaService;

  const mockPrismaService = {
    warehouse_batch_orders: { findUnique: jest.fn().mockResolvedValue(null) },
    orders: {
      findUnique: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _count: 0, _sum: { grand_total_vnd: null } }),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    shipments: {
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn((operation) => typeof operation === 'function'
      ? operation(mockPrismaService)
      : Promise.all(operation)),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamShipmentsService,
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<TeamShipmentsService>(TeamShipmentsService);
    prisma = module.get<PrismaService>(PrismaService);

    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('listUnassignedOrdersForTeams', () => {
    it('keeps the unassigned constraint when searching and includes order items', async () => {
      mockPrismaService.orders.count.mockResolvedValue(0);
      mockPrismaService.orders.findMany.mockResolvedValue([]);
      await service.listUnassignedOrdersForTeams(['team-1'], { q: 'OIY-1' });
      expect(prisma.orders.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          team_id: { in: ['team-1'] },
          order_status: { notIn: ['FULFILLED', 'CANCELLED'] },
          OR: [{ shipment: { is: null } }, { shipment: { assigned_user_id: null, status: 'PENDING' } }],
          AND: [{ OR: [{ code: { contains: 'OIY-1', mode: 'insensitive' } }, { full_name: { contains: 'OIY-1', mode: 'insensitive' } }, { phone: { contains: 'OIY-1', mode: 'insensitive' } }] }],
        }),
        include: expect.objectContaining({ items: true }),
      }));
    });
    it('should query for orders with null shipment OR pending unassigned shipment', async () => {
      const teamIds = ['team-1'];
      const query = { page: 1, limit: 10 };

      mockPrismaService.orders.count.mockResolvedValue(0);
      mockPrismaService.orders.findMany.mockResolvedValue([]);

      await service.listUnassignedOrdersForTeams(teamIds, query);

      const expectedWhere = expect.objectContaining({
        team_id: { in: teamIds },
        OR: [
          { shipment: { is: null } },
          { shipment: { assigned_user_id: null, status: 'PENDING' } },
        ],
      });

      expect(prisma.orders.aggregate).toHaveBeenCalledWith({
        where: expectedWhere, _count: true, _sum: { grand_total_vnd: true },
      });
      expect(prisma.orders.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expectedWhere }),
      );
    });
  });

  it('searches all my shipments on the server and returns nested order items', async () => {
    mockPrismaService.shipments.count.mockResolvedValue(0);
    mockPrismaService.shipments.findMany.mockResolvedValue([]);
    await service.listMyShipments('shipper-1', { q: '090', page: 2, limit: 20 }, { teamIds: ['team-1'], rolesByTeam: { 'team-1': 'STAFF' } });
    expect(prisma.shipments.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ assigned_user_id: 'shipper-1', order: expect.objectContaining({ team_id: { in: ['team-1'] }, OR: expect.arrayContaining([{ phone: { contains: '090', mode: 'insensitive' } }]) }) }),
      skip: 20,
      include: { order: { include: expect.objectContaining({ items: true, team: true }) } },
    }));
  });

  describe.each(['delivered', 'failed'] as const)('mark %s guards', (outcome) => {
    const user = { id: 'shipper-1' };
    const context = { teamIds: ['team-1'], rolesByTeam: { 'team-1': 'STAFF' } };
    const shipment = { id: 'shipment-1', order_id: 'order-1', status: 'IN_TRANSIT', assigned_user_id: user.id };
    const order = { id: 'order-1', code: 'OIY-1', team_id: 'team-1', order_status: 'FULFILLING', seller_name_snapshot: null, shipment };
    const execute = () => outcome === 'delivered'
      ? service.markDelivered(user, context, order.code)
      : service.markFailed(user, context, order.code, { reason: 'Khách hẹn lại' });

    beforeEach(() => {
      mockPrismaService.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment } });
      mockPrismaService.orders.update.mockResolvedValue({});
      mockPrismaService.shipments.update.mockResolvedValue({});
      mockPrismaService.orders.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.shipments.updateMany.mockResolvedValue({ count: 1 });
    });

    it.each(['FULFILLED', 'CANCELLED'])('rejects an already %s order without writing', async (status) => {
      mockPrismaService.orders.findUnique.mockResolvedValue({ ...order, order_status: status });
      await expect(execute()).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrismaService.orders.update).not.toHaveBeenCalled();
      expect(mockPrismaService.shipments.update).not.toHaveBeenCalled();
      expect(mockPrismaService.orders.updateMany).not.toHaveBeenCalled();
      expect(mockPrismaService.shipments.updateMany).not.toHaveBeenCalled();
    });

    it('rejects if the order becomes terminal or leaves its team after it was read', async () => {
      mockPrismaService.orders.updateMany.mockResolvedValue({ count: 0 });
      await expect(execute()).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrismaService.orders.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({
          id: order.id,
          team_id: 'team-1',
          order_status: { notIn: ['FULFILLED', 'CANCELLED'] },
          shipment: { is: expect.objectContaining({ id: shipment.id, assigned_user_id: user.id, status: 'IN_TRANSIT' }) },
        }),
      }));
      expect(mockPrismaService.shipments.updateMany).not.toHaveBeenCalled();
    });

    it('rejects the transaction if assignment or shipment status changes before the shipment write', async () => {
      mockPrismaService.shipments.updateMany.mockResolvedValue({ count: 0 });
      await expect(execute()).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrismaService.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: shipment.id, order_id: order.id, assigned_user_id: user.id, status: 'IN_TRANSIT' },
      }));
      expect(mockPrismaService.$transaction).toHaveBeenCalledWith(expect.any(Function));
    });

    it('does not finish an assigned shipment before delivery starts', async () => {
      mockPrismaService.orders.findUnique.mockResolvedValue({ ...order, shipment: { ...shipment, status: 'ASSIGNED' } });
      await expect(execute()).rejects.toBeInstanceOf(ConflictException);
      expect(mockPrismaService.orders.updateMany).not.toHaveBeenCalled();
    });

    it('keeps current-owner protection for public-sale tasks in the transaction', async () => {
      mockPrismaService.orders.findUnique.mockResolvedValue({ ...order, seller_name_snapshot: 'Người bán công khai', shipment: { ...shipment, assigned_user_id: 'other-shipper' } });
      await expect(execute()).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockPrismaService.orders.updateMany).not.toHaveBeenCalled();
    });

    it('atomically records an in-transit delivery outcome for its current owner', async () => {
      await expect(execute()).resolves.toEqual({ ok: true });
      expect(mockPrismaService.$transaction).toHaveBeenCalledWith(expect.any(Function));
      expect(mockPrismaService.orders.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: outcome === 'delivered'
          ? { order_status: 'FULFILLED', fulfilled_at: expect.any(Date) }
          : { order_status: 'DELIVERY_FAILED', delivery_attempts: { increment: 1 }, delivery_failed_at: expect.any(Date), delivery_failed_reason: 'Khách hẹn lại' },
      }));
      expect(mockPrismaService.shipments.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: outcome === 'delivered' ? { status: 'DELIVERED', delivered_at: expect.any(Date) } : { status: 'FAILED' },
      }));
    });
  });
});

describe('responsibility queue scope', () => {
  const orders = { count: jest.fn().mockResolvedValue(0), aggregate: jest.fn().mockResolvedValue({ _count: 0, _sum: { grand_total_vnd: null } }), findMany: jest.fn().mockResolvedValue([]) };
  const shipments = { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) };
  const prisma = { orders, shipments, $transaction: jest.fn((operations) => Promise.all(operations)) };
  const service = new TeamShipmentsService(prisma as any);
  beforeEach(() => jest.clearAllMocks());

  it('does not query an empty staff scope, but permits admin queues for all team-linked types', async () => {
    await expect(service.listUnassignedOrdersForTeams([], {})).resolves.toEqual({ total: 0, totalAmountVnd: 0, page: 1, limit: 20, data: [] });
    expect(orders.findMany).not.toHaveBeenCalled();
    await service.listUnassignedOrdersForTeams([], { status: 'ASSIGNED' }, true);
    const where = orders.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ team_id: { not: null }, OR: [{ shipment: { is: null } }, { shipment: { assigned_user_id: null, status: 'ASSIGNED' } }] });
    expect(where).not.toHaveProperty('fulfillment_type');
    expect(where).not.toHaveProperty('seller_name_snapshot');
  });

  it('admin sees only their own assignments without team membership, including search and status', async () => {
    await service.listMyShipments('admin-1', { q: 'IT', status: 'ASSIGNED' }, { teamIds: [], rolesByTeam: {}, isAdmin: true });
    const where = shipments.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ assigned_user_id: 'admin-1', status: 'ASSIGNED', order: { OR: expect.any(Array) } });
    expect(where.order).not.toHaveProperty('team_id');
  });

  it('staff assignments remain constrained to current memberships even without a query', async () => {
    await service.listMyShipments('staff-1', {}, { teamIds: ['team-1'], rolesByTeam: { 'team-1': 'STAFF' } });
    expect(shipments.findMany.mock.calls[0][0].where).toMatchObject({
      assigned_user_id: 'staff-1',
      order: { team_id: { in: ['team-1'] }, NOT: { warehouse_batch_order: { is: { batch: { workflow_version: 2 } } } } },
    });
  });
});

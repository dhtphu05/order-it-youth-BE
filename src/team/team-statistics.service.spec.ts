import { Test, TestingModule } from '@nestjs/testing';
import { TeamStatisticsService } from './team-statistics.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from '@prisma/client';

describe('TeamStatisticsService', () => {
  let service: TeamStatisticsService;
  let prisma: PrismaService;

  const mockPrismaService = {
    teams: {
      findMany: jest.fn(),
    },
    orders: {
      count: jest.fn(),
    },
    $queryRaw: jest.fn(),
    shipments: {
      groupBy: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamStatisticsService,
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<TeamStatisticsService>(TeamStatisticsService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getTeamShipmentStats', () => {
    it('should return shipment stats including implicit pending', async () => {
      const teamIds = ['team-1'];
      const mockTeams = [{ id: 'team-1', code: 'T1', name: 'Team One' }];
      // Assume 5 total orders: 1 DELIVERED, 1 FAILED, 3 with no shipment record (Implicit PENDING)
      const mockTotalOrders = 5;
      const mockShipmentStats = [
        { status: 'DELIVERED', _count: { _all: 1 } },
        { status: 'FAILED', _count: { _all: 1 } },
      ];

      mockPrismaService.teams.findMany.mockResolvedValue(mockTeams);
      mockPrismaService.orders.count.mockResolvedValue(mockTotalOrders);
      mockPrismaService.shipments.groupBy.mockResolvedValue(mockShipmentStats);

      const result = await service.getTeamShipmentStats(teamIds);

      expect(result.teams).toHaveLength(1);
      expect(result.teams[0].total_shipments).toBe(5);
      expect(result.teams[0].shipments_by_status).toEqual({
        DELIVERED: 1,
        FAILED: 1,
        PENDING: 3, // 5 - (1+1) = 3
      });

      expect(prisma.orders.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ team_id: 'team-1' }),
        }),
      );
    });

    it('should handle date filters', async () => {
      const teamIds = ['team-1'];
      const from = new Date('2023-01-01');
      const to = new Date('2023-01-31');
      const mockTeams = [{ id: 'team-1', code: 'T1', name: 'Team One' }];

      mockPrismaService.teams.findMany.mockResolvedValue(mockTeams);
      mockPrismaService.shipments.groupBy.mockResolvedValue([]);

      await service.getTeamShipmentStats(teamIds, from, to);

      expect(prisma.shipments.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            order: expect.objectContaining({
              created_at: { gte: from, lte: to },
            }),
          }),
        }),
      );
    });
  });

  describe('getTeamDailyStats', () => {
    const teamIds = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ];

    it('binds every team ID as UUID while retaining inclusive date parameters', async () => {
      mockPrismaService.$queryRaw.mockResolvedValue([]);
      const from = new Date('2026-11-21T00:00:00.000Z');
      const to = new Date('2026-12-04T23:59:59.000Z');

      await service.getTeamDailyStats(teamIds, from, to);

      const [strings, ...parameters] = mockPrismaService.$queryRaw.mock.calls[0];
      const query = Prisma.sql(strings, ...parameters);
      expect(query.text).toMatch(/team_id IN \(\$1::uuid,\$2::uuid\)/);
      expect(query.text).toContain('created_at >= $3::timestamp');
      expect(query.text).toContain('created_at <= $4::timestamp');
      for (const teamId of teamIds) expect(query.text).not.toContain(teamId);
      expect(query.values).toEqual([...teamIds, from.toISOString(), to.toISOString()]);
    });

    it('returns no daily rows without querying when no teams are authorized', async () => {
      await expect(service.getTeamDailyStats([])).resolves.toEqual([]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it.each([
      [new Date('2026-12-01T00:00:00Z'), undefined],
      [undefined, new Date('2026-12-03T23:59:59Z')],
      [undefined, undefined],
    ])('retains default bounds when a date endpoint is omitted (%s, %s)', async (from, to) => {
      const now = new Date('2026-12-04T12:00:00Z');
      jest.useFakeTimers().setSystemTime(now);
      mockPrismaService.$queryRaw.mockResolvedValue([]);
      try {
        await service.getTeamDailyStats(teamIds, from, to);
        const [strings, ...parameters] = mockPrismaService.$queryRaw.mock.calls[0];
        expect(Prisma.sql(strings, ...parameters).values).toEqual([
          ...teamIds,
          (from ?? new Date(0)).toISOString(),
          (to ?? now).toISOString(),
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should return daily stats', async () => {
      const mockRawStats = [
        {
          date: new Date('2024-01-01'),
          total_orders: BigInt(5),
          revenue: BigInt(100000),
        },
        {
          date: new Date('2024-01-02'),
          total_orders: BigInt(3),
          revenue: null,
        },
      ];

      mockPrismaService.$queryRaw.mockResolvedValue(mockRawStats);

      const result = await service.getTeamDailyStats(teamIds);

      expect(result).toEqual([
        { date: new Date('2024-01-01'), total_orders: 5, revenue: 100000 },
        { date: new Date('2024-01-02'), total_orders: 3, revenue: 0 },
      ]);
      expect(prisma.$queryRaw).toHaveBeenCalled();
    });
  });
});

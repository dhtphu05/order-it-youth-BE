import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import {
  itemSalesCalendarDate,
  type AdminItemSalesQueryDto,
} from './admin-item-sales.dto';

type ItemSalesRow = {
  id: string;
  kind: 'variant' | 'combo' | 'legacy';
  name: string;
  sku: string | null;
  paidQuantity: bigint;
  pendingQuantity: bigint;
};

const dayInMilliseconds = 24 * 60 * 60 * 1000;

@Injectable()
export class AdminStatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getItemSales({ teamId, from, to }: AdminItemSalesQueryDto) {
    const fromIsDay = itemSalesCalendarDate.test(from ?? '');
    const toIsDay = itemSalesCalendarDate.test(to ?? '');
    if (fromIsDay !== toIsDay) {
      throw new BadRequestException(
        'Vui lòng chọn đủ ngày bắt đầu và kết thúc hoặc dùng mốc ngày giờ có múi giờ.',
      );
    }
    const start = from
      ? Date.parse(fromIsDay ? `${from}T00:00:00+07:00` : from)
      : undefined;
    const end = to
      ? Date.parse(toIsDay ? `${to}T00:00:00+07:00` : to)
      : undefined;
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new BadRequestException('Ngày giờ tạo đơn không hợp lệ.');
    }
    if (start !== undefined && end !== undefined && start > end) {
      throw new BadRequestException('Mốc kết thúc phải từ mốc bắt đầu trở đi.');
    }

    const teamFilter = teamId
      ? Prisma.sql`AND o.team_id = ${teamId}::uuid`
      : Prisma.empty;
    const startFilter =
      start === undefined
        ? Prisma.empty
        : Prisma.sql`AND o.created_at >= ${new Date(start)}::timestamptz`;
    const endFilter =
      end === undefined
        ? Prisma.empty
        : Prisma.sql`AND o.created_at < ${new Date(end + (toIsDay ? dayInMilliseconds : 1))}::timestamptz`;

    const itemCounts = this.prisma.$queryRaw<ItemSalesRow[]>(Prisma.sql`
      WITH sales AS (
        SELECT i.variant_id AS sold_variant_id,
          CASE WHEN i.variant_id IS NULL THEN i.combo_id END AS sold_combo_id,
          CASE WHEN i.variant_id IS NULL AND i.combo_id IS NULL THEN BTRIM(i.title_snapshot) END AS legacy_title,
          COALESCE(SUM(i.quantity) FILTER (WHERE o.payment_status = 'SUCCESS'), 0) AS "paidQuantity",
          COALESCE(SUM(i.quantity) FILTER (WHERE o.payment_status = 'PENDING'), 0) AS "pendingQuantity"
        FROM order_items i
        JOIN orders o ON o.id = i.order_id
        WHERE o.deleted_at IS NULL
          AND o.order_status <> 'CANCELLED'
          AND o.payment_status IN ('SUCCESS', 'PENDING')
          ${teamFilter}
          ${startFilter}
          ${endFilter}
        GROUP BY sold_variant_id, sold_combo_id, legacy_title
      )
      SELECT COALESCE('variant:' || s.sold_variant_id::text, 'combo:' || s.sold_combo_id::text, 'legacy:' || s.legacy_title) AS id,
        CASE WHEN s.sold_variant_id IS NOT NULL THEN 'variant' WHEN s.sold_combo_id IS NOT NULL THEN 'combo' ELSE 'legacy' END AS kind,
        COALESCE(
          NULLIF(CONCAT_WS(' - ', p.name, NULLIF(BTRIM(v.option1), ''), NULLIF(BTRIM(v.option2), '')), ''),
          c.name,
          NULLIF(s.legacy_title, ''),
          'Mặt hàng cũ'
        ) AS name,
        v.sku, s."paidQuantity", s."pendingQuantity"
      FROM sales s
      LEFT JOIN product_variants v ON v.id = s.sold_variant_id
      LEFT JOIN products p ON p.id = v.product_id
      LEFT JOIN combos c ON c.id = s.sold_combo_id
      ORDER BY "paidQuantity" DESC, name, id
    `);

    const [rows, teams] = await Promise.all([
      itemCounts,
      this.prisma.teams.findMany({
        select: { id: true, name: true, is_active: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
    ]);

    return {
      teams: teams.map(({ is_active, ...team }) => ({
        ...team,
        isActive: is_active,
      })),
      items: rows.map(({ paidQuantity, pendingQuantity, ...item }) => ({
        ...item,
        paidQuantity: Number(paidQuantity),
        pendingQuantity: Number(pendingQuantity),
        totalQuantity: Number(paidQuantity + pendingQuantity),
      })),
    };
  }

  private buildDateFilter(from?: Date, to?: Date): Prisma.ordersWhereInput {
    const where: Prisma.ordersWhereInput = { deleted_at: null };
    if (from && to) {
      where.created_at = { gte: from, lte: to };
    } else if (from) {
      where.created_at = { gte: from };
    } else if (to) {
      where.created_at = { lte: to };
    }
    return where;
  }

  async getOverallStats(from?: Date, to?: Date) {
    const dateFilter = this.buildDateFilter(from, to);

    // 1. Total Revenue (Payment Status = SUCCESS)
    const revenueAgg = await this.prisma.orders.aggregate({
      where: {
        ...dateFilter,
        payment_status: 'SUCCESS',
      },
      _sum: {
        grand_total_vnd: true,
      },
    });

    // 2. Order Counts by Status
    const statusAgg = await this.prisma.orders.groupBy({
      by: ['order_status'],
      where: dateFilter,
      _count: {
        _all: true,
      },
    });

    // 3. Total Orders
    const totalOrders = await this.prisma.orders.count({
      where: dateFilter,
    });

    const statusCounts = statusAgg.reduce(
      (acc, curr) => {
        acc[curr.order_status] = curr._count._all;
        return acc;
      },
      {} as Record<string, number>,
    );

    return {
      period: { from, to },
      total_revenue_vnd: Number(revenueAgg._sum.grand_total_vnd || 0),
      total_orders: totalOrders,
      orders_by_status: statusCounts,
    };
  }

  async getTeamStats(from?: Date, to?: Date) {
    const dateFilter = this.buildDateFilter(from, to);

    // Get all teams (active or inactive) to show full history
    const teams = await this.prisma.teams.findMany({
      // where: { is_active: true }, // Removed to show historical stats
      select: { id: true, code: true, name: true },
    });

    const stats = await Promise.all(
      teams.map(async (team) => {
        // Revenue for this team
        const revenueAgg = await this.prisma.orders.aggregate({
          where: {
            ...dateFilter,
            team_id: team.id,
            payment_status: 'SUCCESS',
          },
          _sum: {
            grand_total_vnd: true,
          },
        });

        // Total orders for this team
        const totalOrders = await this.prisma.orders.count({
          where: {
            ...dateFilter,
            team_id: team.id,
          },
        });

        // Count by status for this team
        const statusAgg = await this.prisma.orders.groupBy({
          by: ['order_status'],
          where: {
            ...dateFilter,
            team_id: team.id,
          },
          _count: {
            _all: true,
          },
        });

        const statusCounts = statusAgg.reduce(
          (acc, curr) => {
            acc[curr.order_status] = curr._count._all;
            return acc;
          },
          {} as Record<string, number>,
        );

        return {
          team: {
            id: team.id,
            code: team.code,
            name: team.name,
          },
          total_revenue_vnd: Number(revenueAgg._sum.grand_total_vnd || 0),
          total_orders: totalOrders,
          orders_by_status: statusCounts,
        };
      }),
    );

    return {
      period: { from, to },
      teams: stats,
    };
  }

  async getDailyStats(from?: Date, to?: Date) {
    // Build SQL conditions manually or parameters for raw query
    // Since we need to group by date(created_at), we use queryRaw

    let dateCondition = Prisma.sql`1=1`;

    if (from && to) {
      dateCondition = Prisma.sql`created_at >= ${from} AND created_at <= ${to}`;
    } else if (from) {
      dateCondition = Prisma.sql`created_at >= ${from}`;
    } else if (to) {
      dateCondition = Prisma.sql`created_at <= ${to}`;
    }

    const rawStats = await this.prisma.$queryRaw<any[]>`
            SELECT 
                DATE(created_at) as date,
                COUNT(*) as total_orders,
                SUM(CASE WHEN payment_status = 'SUCCESS' THEN grand_total_vnd ELSE 0 END) as revenue
            FROM orders
            WHERE deleted_at IS NULL AND ${dateCondition}
            GROUP BY DATE(created_at)
            ORDER BY DATE(created_at) DESC
        `;

    // Map deserialized BigInt/dates if necessary, though prisma returns standard objects usually.
    // It's safer to map number fields to prevent BigInt serialization issues in JSON.

    return rawStats.map((stat) => ({
      date: stat.date, // likely a Date object or string depending on driver
      total_orders: Number(stat.total_orders),
      revenue: Number(stat.revenue || 0),
    }));
  }
}

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { SalesLeaderboardQueryDto } from './sales-leaderboard.dto';

type Team = { id: string; code: string; name: string; isActive: boolean };
export type SalesLeaderboardAccess = { id: string; role: 'ADMIN' | 'STAFF' };
type Metrics = {
  revenueVnd: number;
  paidOrders: number;
  demoPaidOrders: number;
};
type RawSale = {
  userId: string | null;
  teamId: string | null;
  revenueVnd: string;
  paidOrders: string;
  demoPaidOrders: string;
};
type Snapshot = {
  actorExists: boolean;
  effectiveTeamId: string | null;
  availableTeams: Team[];
  teamExists: boolean;
  people: { userId: string; name: string }[];
  teams: Team[];
  memberships: { userId: string; teamId: string }[];
  currentMemberships: { userId: string; teamId: string }[];
  sales: RawSale[];
};
const metrics = (): Metrics => ({
  revenueVnd: 0,
  paidOrders: 0,
  demoPaidOrders: 0,
});
function integer(value: string | number) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0)
    throw new InternalServerErrorException(
      'Số liệu thống kê vượt giới hạn xử lý.',
    );
  return result;
}
const add = (left: Metrics, right: Metrics): Metrics => ({
  revenueVnd: integer(left.revenueVnd + right.revenueVnd),
  paidOrders: integer(left.paidOrders + right.paidOrders),
  demoPaidOrders: integer(left.demoPaidOrders + right.demoPaidOrders),
});
const total = (rows: Metrics[]) => rows.reduce(add, metrics());
function ranked<
  T extends {
    name: string;
    revenueVnd: number;
    paidOrders: number;
    rank: number | null;
  },
>(rows: T[], id: (row: T) => string) {
  const sorted = [...rows].sort(
    (a, b) =>
      b.revenueVnd - a.revenueVnd ||
      b.paidOrders - a.paidOrders ||
      a.name.localeCompare(b.name, 'vi') ||
      id(a).localeCompare(id(b)),
  );
  let rank = 0;
  return sorted.map((row, index) => {
    if (index === 0 || row.revenueVnd !== sorted[index - 1].revenueVnd)
      rank = index + 1;
    return { ...row, rank: row.revenueVnd > 0 ? rank : null };
  });
}

@Injectable()
export class SalesLeaderboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSalesLeaderboard(
    query: SalesLeaderboardQueryDto,
    access: SalesLeaderboardAccess,
  ) {
    if (
      !access ||
      !isUUID(access.id) ||
      !['ADMIN', 'STAFF'].includes(access.role)
    ) {
      throw new UnauthorizedException('Authentication required');
    }
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (
      (from && !Number.isFinite(from.getTime())) ||
      (to && !Number.isFinite(to.getTime())) ||
      (from && to && from > to)
    ) {
      throw new BadRequestException(
        'Khoảng ngày không hợp lệ. Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.',
      );
    }
    const teamId = query.teamId ?? null;
    const includeDemo = query.includeDemo ?? true;
    // One SELECT gives roster, attribution and aggregates the same PostgreSQL snapshot.
    // Memberships never join orders: multiple memberships cannot multiply sales.
    const [snapshot] = await this.prisma.$queryRaw<Snapshot[]>`
      WITH actor AS (
        SELECT u.id, u.role FROM users u
        WHERE u.id = ${access.id}::uuid AND u.role = ${access.role}::user_role
      ), authorized_teams AS (
        SELECT t.id, t.code, t.name, t.is_active FROM teams t CROSS JOIN actor a
        WHERE a.role = 'ADMIN' OR EXISTS (
          SELECT 1 FROM team_members m WHERE m.team_id = t.id AND m.user_id = a.id
            AND m.role IN ('STAFF', 'MANAGER')
        )
      ), requested_scope AS (
        SELECT a.role, CASE WHEN a.role = 'ADMIN' THEN ${teamId}::uuid
          ELSE COALESCE(${teamId}::uuid, (SELECT t.id FROM authorized_teams t ORDER BY t.code, t.id LIMIT 1)) END AS "teamId"
        FROM actor a
      ), permitted_scope AS (
        SELECT s.* FROM requested_scope s
        WHERE s.role = 'ADMIN' OR EXISTS (SELECT 1 FROM authorized_teams t WHERE t.id = s."teamId")
      ), candidate_orders AS (
        SELECT COALESCE(o.seller_user_id, o.created_by_user_id) AS "userId",
          o.team_id AS "teamId", o.grand_total_vnd,
          (o.code LIKE 'DEMO-%' OR EXISTS (
            SELECT 1 FROM payments p WHERE p.order_id = o.id AND (
              p.provider_payload->>'demo' = 'true' OR p.provider_payload->>'batch' LIKE 'DEMO-%'
            )
          )) AS "isDemo"
        FROM orders o CROSS JOIN permitted_scope s
        WHERE o.deleted_at IS NULL AND o.payment_status = 'SUCCESS' AND o.order_status <> 'CANCELLED'
          AND (s."teamId" IS NULL OR o.team_id = s."teamId")
          AND (${from}::timestamptz IS NULL OR o.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR o.created_at <= ${to}::timestamptz)
      ), sales AS (
        SELECT "userId", "teamId", SUM(grand_total_vnd)::text AS "revenueVnd",
          COUNT(*)::text AS "paidOrders", COUNT(*) FILTER (WHERE "isDemo")::text AS "demoPaidOrders"
        FROM candidate_orders WHERE ${includeDemo} OR NOT "isDemo"
        GROUP BY "userId", "teamId"
      ), roster AS (
        SELECT DISTINCT u.id AS "userId", t.id AS "teamId"
        FROM users u JOIN team_members m ON m.user_id = u.id JOIN teams t ON t.id = m.team_id
          CROSS JOIN permitted_scope s
        WHERE u.role = 'STAFF' AND m.role IN ('STAFF', 'MANAGER')
          AND (s."teamId" IS NULL OR t.id = s."teamId")
      ), person_ids AS (
        SELECT "userId" FROM roster UNION SELECT "userId" FROM sales WHERE "userId" IS NOT NULL
      ), current_memberships AS (
        SELECT DISTINCT m.user_id AS "userId", m.team_id AS "teamId"
        FROM team_members m JOIN person_ids p ON p."userId" = m.user_id CROSS JOIN permitted_scope s
        WHERE (s."teamId" IS NULL OR m.team_id = s."teamId")
      )
      SELECT
        EXISTS (SELECT 1 FROM actor) AS "actorExists",
        (SELECT s."teamId" FROM permitted_scope s) AS "effectiveTeamId",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name, 'isActive', t.is_active) ORDER BY t.code, t.id)
          FROM authorized_teams t), '[]'::jsonb) AS "availableTeams",
        (${teamId}::uuid IS NULL OR EXISTS (SELECT 1 FROM teams WHERE id = ${teamId}::uuid)) AS "teamExists",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('userId', u.id, 'name', u.full_name))
          FROM users u JOIN person_ids p ON p."userId" = u.id), '[]'::jsonb) AS people,
        COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM roster r), '[]'::jsonb) AS memberships,
        COALESCE((SELECT jsonb_agg(to_jsonb(m)) FROM current_memberships m), '[]'::jsonb) AS "currentMemberships",
        COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM sales s), '[]'::jsonb) AS sales,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'code', t.code, 'name', t.name, 'isActive', t.is_active))
          FROM teams t CROSS JOIN permitted_scope s WHERE (s."teamId" IS NULL OR t.id = s."teamId")), '[]'::jsonb) AS teams
    `;
    if (!snapshot)
      throw new InternalServerErrorException(
        'Không đọc được dữ liệu bảng xếp hạng.',
      );
    if (!snapshot.actorExists)
      throw new UnauthorizedException('ACCOUNT_NOT_FOUND');
    const availableTeams = snapshot.availableTeams.map((team) => ({
      id: team.id,
      code: team.code,
      name: team.name,
      isActive: team.isActive,
    }));
    if (access.role === 'STAFF') {
      if (!availableTeams.length)
        throw new ForbiddenException({
          error_code: 'NO_TEAM_MEMBERSHIP',
          message: 'Bạn chưa thuộc đội nào để xem bảng xếp hạng.',
        });
      if (
        !snapshot.effectiveTeamId ||
        !availableTeams.some((team) => team.id === snapshot.effectiveTeamId) ||
        (teamId !== null && !availableTeams.some((team) => team.id === teamId))
      ) {
        throw new ForbiddenException({
          error_code: 'TEAM_ACCESS_DENIED',
          message: 'Bạn chỉ được xem bảng xếp hạng của đội mình.',
        });
      }
    }
    if (!snapshot.teamExists)
      throw new NotFoundException('Không tìm thấy đội.');
    const effectiveTeamId =
      access.role === 'ADMIN' ? teamId : snapshot.effectiveTeamId;
    return {
      ...this.buildResponse(
        snapshot,
        { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null },
        effectiveTeamId,
        includeDemo,
      ),
      scope: {
        kind:
          effectiveTeamId === null ? ('campaign' as const) : ('team' as const),
        teamId: effectiveTeamId,
      },
      availableTeams,
    };
  }

  private buildResponse(
    snapshot: Snapshot,
    period: { from: string | null; to: string | null },
    teamId: string | null,
    includeDemo: boolean,
  ) {
    const sales = snapshot.sales.map((sale) => ({
      userId: sale.userId,
      teamId: sale.teamId,
      revenueVnd: integer(sale.revenueVnd),
      paidOrders: integer(sale.paidOrders),
      demoPaidOrders: integer(sale.demoPaidOrders),
    }));
    const peopleIds = new Set(snapshot.people.map((person) => person.userId));
    const teamsById = new Map(snapshot.teams.map((team) => [team.id, team]));
    const people = snapshot.people.map((person) => {
      const ownSales = sales.filter((sale) => sale.userId === person.userId);
      const eligibleTeams = new Set(
        snapshot.memberships
          .filter((member) => member.userId === person.userId)
          .map((member) => member.teamId),
      );
      const currentTeams = new Set([
        ...eligibleTeams,
        ...snapshot.currentMemberships
          .filter((member) => member.userId === person.userId)
          .map((member) => member.teamId),
      ]);
      const creditedTeams = ownSales.flatMap((sale) =>
        sale.teamId ? [sale.teamId] : [],
      );
      return {
        userId: person.userId,
        name: person.name,
        ...total(ownSales),
        rank: null as number | null,
        teams: [...new Set([...eligibleTeams, ...creditedTeams])]
          .flatMap((id) => {
            const team = teamsById.get(id);
            if (!team) return [];
            const totals = total(ownSales.filter((sale) => sale.teamId === id));
            return [
              {
                id: team.id,
                code: team.code,
                name: team.name,
                isActive: team.isActive,
                isCurrentMember: currentTeams.has(id),
                revenueVnd: totals.revenueVnd,
                paidOrders: totals.paidOrders,
              },
            ];
          })
          .sort(
            (a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id),
          ),
      };
    });
    const teams = snapshot.teams.map((team) => {
      const teamSales = sales.filter((sale) => sale.teamId === team.id);
      const currentMembers = snapshot.memberships
        .filter(
          (member) => member.teamId === team.id && peopleIds.has(member.userId),
        )
        .map((member) => member.userId);
      const sellers = teamSales.flatMap((sale) =>
        sale.userId && peopleIds.has(sale.userId) ? [sale.userId] : [],
      );
      return {
        id: team.id,
        code: team.code,
        name: team.name,
        isActive: team.isActive,
        ...total(teamSales),
        rank: null as number | null,
        volunteerCount: new Set([...currentMembers, ...sellers]).size,
      };
    });
    const unattributed = total(
      sales.filter((sale) => !sale.userId || !peopleIds.has(sale.userId)),
    );
    const unassigned = total(
      sales.filter((sale) => !sale.teamId || !teamsById.has(sale.teamId)),
    );
    const summary = {
      ...total(sales),
      volunteerCount: people.length,
      teamCount: teams.length,
      unattributedPaidOrders: unattributed.paidOrders,
      unattributedRevenueVnd: unattributed.revenueVnd,
      unassignedTeamPaidOrders: unassigned.paidOrders,
      unassignedTeamRevenueVnd: unassigned.revenueVnd,
    };
    return {
      period: { ...period, dateBasis: 'created_at' as const },
      filters: { teamId, includeDemo },
      summary,
      volunteers: ranked(people, (person) => person.userId),
      teams: ranked(teams, (team) => team.id),
    };
  }
}

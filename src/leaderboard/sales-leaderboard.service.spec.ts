import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  SalesLeaderboardAccess,
  SalesLeaderboardService,
} from './sales-leaderboard.service';

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';
const ADMIN: SalesLeaderboardAccess = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'ADMIN',
};
const STAFF: SalesLeaderboardAccess = {
  id: '44444444-4444-4444-8444-444444444444',
  role: 'STAFF',
};
const teams = [
  { id: TEAM_A, code: 'A', name: 'Đội A', isActive: true },
  { id: TEAM_B, code: 'B', name: 'Đội B', isActive: false },
];
const empty = () => ({
  people: [],
  memberships: [],
  currentMemberships: [],
  sales: [],
  teams: [],
  teamExists: true,
  actorExists: true,
  effectiveTeamId: null as string | null,
  availableTeams: teams,
});
const fixture = () => ({
  teamExists: true,
  actorExists: true,
  effectiveTeamId: null as string | null,
  availableTeams: teams,
  currentMemberships: [] as { userId: string; teamId: string }[],
  teams,
  people: [
    { userId: 'seller-a', name: 'An', phone: 'PRIVATE', email: 'PRIVATE' },
    { userId: 'seller-b', name: 'Bình' },
    { userId: 'historical', name: 'Đã rời đội' },
    { userId: 'zero', name: 'Chưa bán' },
  ],
  memberships: [
    { userId: 'seller-a', teamId: TEAM_A },
    { userId: 'seller-a', teamId: TEAM_B },
    { userId: 'seller-b', teamId: TEAM_A },
    { userId: 'zero', teamId: TEAM_A },
  ],
  sales: [
    {
      userId: 'seller-a',
      teamId: TEAM_A,
      revenueVnd: '60000',
      paidOrders: '2',
      demoPaidOrders: '1',
    },
    {
      userId: 'seller-a',
      teamId: TEAM_B,
      revenueVnd: '40000',
      paidOrders: '1',
      demoPaidOrders: '0',
    },
    {
      userId: 'seller-b',
      teamId: TEAM_A,
      revenueVnd: '100000',
      paidOrders: '4',
      demoPaidOrders: '2',
    },
    {
      userId: 'historical',
      teamId: TEAM_B,
      revenueVnd: '50000',
      paidOrders: '1',
      demoPaidOrders: '0',
    },
    {
      userId: null,
      teamId: TEAM_A,
      revenueVnd: '12000',
      paidOrders: '1',
      demoPaidOrders: '0',
    },
    {
      userId: 'historical',
      teamId: null,
      revenueVnd: '5000',
      paidOrders: '1',
      demoPaidOrders: '0',
    },
  ],
});
function createService(snapshot = fixture()) {
  const prisma = { $queryRaw: jest.fn().mockResolvedValue([snapshot]) };
  return {
    service: new SalesLeaderboardService(prisma as unknown as PrismaService),
    prisma,
  };
}

describe('SalesLeaderboardService', () => {
  it('aggregates each seller once across memberships, preserving historical team credit and unassigned totals', async () => {
    const snapshot = fixture();
    const before = JSON.stringify(snapshot);
    const { service, prisma } = createService(snapshot);
    const result = await service.getSalesLeaderboard({}, ADMIN);
    expect(JSON.stringify(snapshot)).toBe(before);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(result.filters).toEqual({ teamId: null, includeDemo: true });
    expect(result.scope).toEqual({ kind: 'campaign', teamId: null });
    expect(result.availableTeams).toEqual(teams);
    expect(result.period).toEqual({
      from: null,
      to: null,
      dateBasis: 'created_at',
    });
    expect(result.summary).toEqual({
      revenueVnd: 267000,
      paidOrders: 10,
      demoPaidOrders: 3,
      volunteerCount: 4,
      teamCount: 2,
      unattributedPaidOrders: 1,
      unattributedRevenueVnd: 12000,
      unassignedTeamPaidOrders: 1,
      unassignedTeamRevenueVnd: 5000,
    });
    expect(result.volunteers.map((row) => [row.userId, row.rank])).toEqual([
      ['seller-b', 1],
      ['seller-a', 1],
      ['historical', 3],
      ['zero', null],
    ]);
    expect(
      result.volunteers.find((row) => row.userId === 'seller-a'),
    ).toMatchObject({ revenueVnd: 100000, paidOrders: 3 });
    expect(
      result.volunteers.find((row) => row.userId === 'seller-a')?.teams,
    ).toHaveLength(2);
    expect(
      result.volunteers.find((row) => row.userId === 'historical')?.teams,
    ).toEqual([
      { ...teams[1], isCurrentMember: false, revenueVnd: 50000, paidOrders: 1 },
    ]);
    expect(result.teams).toEqual([
      {
        ...teams[0],
        rank: 1,
        revenueVnd: 172000,
        paidOrders: 7,
        demoPaidOrders: 3,
        volunteerCount: 3,
      },
      {
        ...teams[1],
        rank: 2,
        revenueVnd: 90000,
        paidOrders: 2,
        demoPaidOrders: 0,
        volunteerCount: 2,
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('PRIVATE');
    expect(serialized).not.toContain('phone');
    expect(serialized).not.toContain('email');
    expect(serialized).not.toContain('quantity');
  });

  it('keeps zero-revenue members and teams unranked, with stable name and ID ordering for tied rows', async () => {
    const { service } = createService({
      ...empty(),
      teams,
      people: [
        { userId: 'b', name: 'An' },
        { userId: 'a', name: 'An' },
      ],
      memberships: [
        { userId: 'b', teamId: TEAM_A },
        { userId: 'a', teamId: TEAM_A },
      ],
      sales: [],
    } as ReturnType<typeof fixture>);
    const result = await service.getSalesLeaderboard({}, ADMIN);
    expect(
      result.volunteers.map((row) => [row.userId, row.rank, row.revenueVnd]),
    ).toEqual([
      ['a', null, 0],
      ['b', null, 0],
    ]);
    expect(result.teams.map((row) => row.rank)).toEqual([null, null]);
    expect(result.summary.paidOrders).toBe(0);
  });

  it('handles an empty roster without inventing unknown volunteer or team groups', async () => {
    const { service } = createService(empty() as ReturnType<typeof fixture>);
    const result = await service.getSalesLeaderboard(
      { includeDemo: false },
      ADMIN,
    );
    expect(result.volunteers).toEqual([]);
    expect(result.teams).toEqual([]);
    expect(result.summary.volunteerCount).toBe(0);
    expect(result.filters.includeDemo).toBe(false);
  });

  it('preserves inactive teams and their current zero-sales staff in the all-team and selected-team views', async () => {
    const snapshot = {
      ...empty(),
      teams: [teams[1]],
      people: [{ userId: 'inactive-member', name: 'Thành viên đội đã đóng' }],
      memberships: [{ userId: 'inactive-member', teamId: TEAM_B }],
      sales: [],
    } as ReturnType<typeof fixture>;
    const { service, prisma } = createService(snapshot);
    const result = await service.getSalesLeaderboard({ teamId: TEAM_B }, ADMIN);
    expect(result.teams[0]).toMatchObject({
      id: TEAM_B,
      isActive: false,
      rank: null,
      volunteerCount: 1,
      revenueVnd: 0,
    });
    expect(result.volunteers[0].teams).toEqual([
      { ...teams[1], isCurrentMember: true, revenueVnd: 0, paidOrders: 0 },
    ]);
    const [strings, ...parameters] = prisma.$queryRaw.mock.calls[0];
    expect(Prisma.sql(strings, ...parameters).text).not.toContain(
      't.is_active = TRUE',
    );
    expect(Prisma.sql(strings, ...parameters).text).not.toContain(
      't.is_active OR',
    );
  });

  it('retains a historical seller current membership after a role change without adding zero-sale admins', async () => {
    const snapshot = {
      ...empty(),
      teams,
      people: [{ userId: 'promoted-admin', name: 'Người bán đã đổi vai trò' }],
      memberships: [],
      currentMemberships: [
        { userId: 'promoted-admin', teamId: TEAM_A },
        { userId: 'promoted-admin', teamId: TEAM_B },
      ],
      sales: [
        {
          userId: 'promoted-admin',
          teamId: TEAM_B,
          revenueVnd: '25000',
          paidOrders: '1',
          demoPaidOrders: '0',
        },
      ],
    } as ReturnType<typeof fixture>;
    const { service, prisma } = createService(snapshot);
    const result = await service.getSalesLeaderboard({}, ADMIN);
    expect(result.volunteers).toHaveLength(1);
    expect(result.volunteers[0].teams).toHaveLength(1);
    expect(result.volunteers[0].teams[0].id).toBe(TEAM_B);
    expect(result.volunteers[0].teams[0].isCurrentMember).toBe(true);
    expect(
      result.teams.find((team) => team.id === TEAM_A)?.volunteerCount,
    ).toBe(0);
    const [strings, ...parameters] = prisma.$queryRaw.mock.calls[0];
    const query = Prisma.sql(strings, ...parameters).text;
    expect(query).toContain('FROM team_members m JOIN person_ids p');
    expect(query).toContain(
      "WHERE u.role = 'STAFF' AND m.role IN ('STAFF', 'MANAGER')",
    );
    expect(query).toContain('FROM current_memberships m');
  });

  it('uses a single parameterized snapshot with seller-first attribution, valid sales and strict demo exclusion', async () => {
    const { service, prisma } = createService();
    const from = '2026-12-01T00:00:00+07:00';
    const to = '2026-12-05T23:59:59+07:00';
    await service.getSalesLeaderboard(
      {
        teamId: TEAM_A,
        from,
        to,
        includeDemo: false,
      },
      ADMIN,
    );
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    const query = Prisma.sql(strings, ...values);
    expect(query.text).toContain(
      'COALESCE(o.seller_user_id, o.created_by_user_id)',
    );
    expect(query.text).toContain("o.payment_status = 'SUCCESS'");
    expect(query.text).toContain("o.order_status <> 'CANCELLED'");
    expect(query.text).toContain("o.code LIKE 'DEMO-%'");
    expect(query.text).toContain("p.provider_payload->>'demo' = 'true'");
    expect(query.text).toContain("p.provider_payload->>'batch' LIKE 'DEMO-%'");
    expect(query.text).toContain('WHERE');
    expect(query.text).toContain('OR NOT "isDemo"');
    expect(query.text).toContain('::uuid');
    expect(query.text).not.toContain(TEAM_A);
    expect(query.text).not.toContain('assigned_user_id');
    expect(query.text).toContain('SELECT DISTINCT u.id');
    expect(query.text).toContain("u.role = 'STAFF'");
    expect(query.values).toContain(TEAM_A);
    expect(query.values).toContain(false);
    expect(query.values).toContainEqual(new Date(from));
    expect(query.values).toContainEqual(new Date(to));
  });

  it('scopes roster, historical credit and person breakdowns to the selected team', async () => {
    const snapshot = fixture();
    snapshot.teams = [teams[0]];
    snapshot.people = snapshot.people.filter(
      (row) => row.userId !== 'historical',
    );
    snapshot.memberships = snapshot.memberships.filter(
      (row) => row.teamId === TEAM_A,
    );
    snapshot.sales = snapshot.sales.filter((row) => row.teamId === TEAM_A);
    const { service } = createService(snapshot);
    const result = await service.getSalesLeaderboard({ teamId: TEAM_A }, ADMIN);
    expect(result.summary.revenueVnd).toBe(172000);
    expect(
      result.volunteers.find((row) => row.userId === 'seller-a')?.revenueVnd,
    ).toBe(60000);
    expect(
      result.volunteers.every((row) =>
        row.teams.every((team) => team.id === TEAM_A),
      ),
    ).toBe(true);
    expect(result.teams).toHaveLength(1);
  });

  it('rejects unknown teams and invalid/reversed dates before exposing results', async () => {
    const { service, prisma } = createService();
    await expect(
      service.getSalesLeaderboard({ from: 'invalid' }, ADMIN),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.getSalesLeaderboard(
        {
          from: '2026-12-05T00:00:00Z',
          to: '2026-12-01T00:00:00Z',
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    prisma.$queryRaw.mockResolvedValue([{ ...empty(), teamExists: false }]);
    await expect(
      service.getSalesLeaderboard({ teamId: TEAM_A }, ADMIN),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('fails explicitly for unsafe totals or a missing aggregate row instead of returning inaccurate zeroes', async () => {
    const { service, prisma } = createService();
    const snapshot = fixture();
    snapshot.sales[0].revenueVnd = '9007199254740992';
    prisma.$queryRaw.mockResolvedValue([snapshot]);
    await expect(service.getSalesLeaderboard({}, ADMIN)).rejects.toMatchObject({
      status: 500,
    });
    prisma.$queryRaw.mockResolvedValue([]);
    await expect(service.getSalesLeaderboard({}, ADMIN)).rejects.toMatchObject({
      status: 500,
    });
  });

  it('requires a live actor and revalidates its current database role before returning any aggregates', async () => {
    const { service, prisma } = createService();
    await expect(
      service.getSalesLeaderboard(
        {},
        undefined as unknown as SalesLeaderboardAccess,
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    prisma.$queryRaw.mockResolvedValue([{ ...empty(), actorExists: false }]);
    await expect(service.getSalesLeaderboard({}, ADMIN)).rejects.toMatchObject({
      status: 401,
    });
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    const query = Prisma.sql(strings, ...values);
    expect(query.text).toContain('u.role =');
    expect(query.text).toContain('::user_role');
    expect(query.values).toContain(ADMIN.id);
    expect(query.values).toContain('ADMIN');
  });

  it('defaults STAFF to one own team and returns only that scope, including its zero-sales members', async () => {
    const snapshot = fixture();
    snapshot.availableTeams = [teams[0]];
    snapshot.effectiveTeamId = TEAM_A;
    snapshot.teams = [teams[0]];
    snapshot.sales = snapshot.sales.filter((sale) => sale.teamId === TEAM_A);
    snapshot.people = snapshot.people.filter(
      (person) => person.userId !== 'historical',
    );
    snapshot.memberships = snapshot.memberships.filter(
      (member) => member.teamId === TEAM_A,
    );
    const { service, prisma } = createService(snapshot);
    const result = await service.getSalesLeaderboard({}, STAFF);
    expect(result.scope).toEqual({ kind: 'team', teamId: TEAM_A });
    expect(result.filters.teamId).toBe(TEAM_A);
    expect(result.availableTeams).toEqual([teams[0]]);
    expect(result.summary.revenueVnd).toBe(172000);
    expect(result.volunteers.map((person) => person.userId)).not.toContain(
      'historical',
    );
    expect(result.volunteers.some((person) => person.userId === 'zero')).toBe(
      true,
    );
    expect(result.teams.every((team) => team.id === TEAM_A)).toBe(true);
    expect(
      result.volunteers.every((person) =>
        person.teams.every((team) => team.id === TEAM_A),
      ),
    ).toBe(true);
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    const query = Prisma.sql(strings, ...values);
    expect(query.text).toContain('authorized_teams AS');
    expect(query.text).toContain('permitted_scope AS');
    expect(query.text).toContain('ORDER BY t.code, t.id LIMIT 1');
    expect(query.text).toContain('CROSS JOIN permitted_scope');
    expect(query.text).not.toContain(STAFF.id);
    expect(query.values).toContain(STAFF.id);
  });

  it('allows STAFF to switch between own teams, including an inactive team, without aggregating them together', async () => {
    const snapshot = fixture();
    snapshot.effectiveTeamId = TEAM_B;
    snapshot.teams = [teams[1]];
    snapshot.sales = snapshot.sales.filter((sale) => sale.teamId === TEAM_B);
    snapshot.people = snapshot.people.filter((person) =>
      ['seller-a', 'historical'].includes(person.userId),
    );
    snapshot.memberships = snapshot.memberships.filter(
      (member) => member.teamId === TEAM_B,
    );
    const { service } = createService(snapshot);
    const result = await service.getSalesLeaderboard({ teamId: TEAM_B }, STAFF);
    expect(result.scope).toEqual({ kind: 'team', teamId: TEAM_B });
    expect(result.availableTeams).toEqual(teams);
    expect(result.summary.revenueVnd).toBe(90000);
    expect(result.teams).toHaveLength(1);
    expect(result.teams[0].isActive).toBe(false);
  });

  it('rejects foreign team tampering and membership-free STAFF even when the account is a team MANAGER elsewhere', async () => {
    const snapshot = {
      ...empty(),
      availableTeams: [teams[0]],
      effectiveTeamId: null,
    };
    const { service, prisma } = createService(
      snapshot as ReturnType<typeof fixture>,
    );
    await expect(
      service.getSalesLeaderboard({ teamId: TEAM_B }, STAFF),
    ).rejects.toMatchObject({ status: 403 });
    prisma.$queryRaw.mockResolvedValue([{ ...empty(), availableTeams: [] }]);
    await expect(service.getSalesLeaderboard({}, STAFF)).rejects.toMatchObject({
      status: 403,
      response: expect.objectContaining({ error_code: 'NO_TEAM_MEMBERSHIP' }),
    });
    prisma.$queryRaw.mockResolvedValue([
      { ...empty(), availableTeams: [teams[0]], effectiveTeamId: null },
    ]);
    await expect(service.getSalesLeaderboard({}, STAFF)).rejects.toMatchObject({
      status: 403,
    });
  });
});
